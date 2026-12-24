/* MISE · light and dark mode, the same file in every MISE app.
 *
 * Load it first in <head>:  <script src="/shared/mise-theme.js"></script>
 *
 * - The choice (light or dark) is remembered across every hellomise.ai app, staff and customers alike.
 *   Until someone chooses, it follows the device's own setting.
 * - Dark mode is the "warm" MISE dark: espresso blacks, warm-white text, dark glass, one soft amber light.
 *   It is worked out from each app's own styles when the page loads, so new screens get it automatically:
 *   cream glass turns to dark glass, ink text to warm white, ink buttons to light buttons, and status
 *   colours are lifted so they still read on dark.
 * - A small sun/moon button switches it. Apps can place it: <span data-mise-theme-slot></span>;
 *   otherwise it floats in a corner.
 * - window.MiseTheme: { mode(), set('light'|'dark'|'auto'), toggle() }.
 */
(function () {
  'use strict';
  if (window.MiseTheme) return;
  var DOC = document.documentElement;
  // Where the switch sits: <script src=".../mise-theme.js" data-switch-host=".tb" data-switch-before=".me">
  var SELF = document.currentScript;
  var SW_HOST = SELF && SELF.getAttribute('data-switch-host') || '';
  var SW_BEFORE = SELF && SELF.getAttribute('data-switch-before') || '';
  var DEF = SELF && SELF.getAttribute('data-default') || '';  // page default when no saved choice (else follow device)
  var KEY = 'mise_theme';

  // ---- the choice -------------------------------------------------------------------------------
  function readChoice() {
    var m = /(?:^|;\s*)mise_theme=(light|dark)/.exec(document.cookie);
    if (m) return m[1];
    try { var v = localStorage.getItem(KEY); if (v === 'light' || v === 'dark') return v; } catch (e) {}
    return (DEF === 'light' || DEF === 'dark') ? DEF : 'auto';
  }
  function saveChoice(v) {
    var host = location.hostname, dom = /(^|\.)hellomise\.ai$/.test(host) ? '; domain=.hellomise.ai' : '';
    if (v === 'auto') document.cookie = KEY + '=; path=/; max-age=0' + dom;
    else document.cookie = KEY + '=' + v + '; path=/; max-age=31536000; samesite=lax' + dom + (location.protocol === 'https:' ? '; secure' : '');
    try { if (v === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, v); } catch (e) {}
  }
  var sys = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : { matches: false };
  var choice = readChoice();
  var mode = function () { return choice === 'auto' ? (sys.matches ? 'dark' : 'light') : choice; };

  // ---- colour maths -----------------------------------------------------------------------------
  function parse(c) {
    c = c.trim().toLowerCase();
    if (c === 'white') return [255, 255, 255, 1];
    if (c === 'black') return [0, 0, 0, 1];
    var m;
    if (c[0] === '#') {
      var h = c.slice(1);
      if (h.length === 3 || h.length === 4) h = h.split('').map(function (x) { return x + x; }).join('');
      if (h.length !== 6 && h.length !== 8) return null;
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
    }
    if ((m = /^rgba?\(([^)]+)\)$/.exec(c))) {
      var p = m[1].split(/[\s,\/]+/).filter(Boolean);
      if (p.length < 3) return null;
      var a = p[3] == null ? 1 : (/%$/.test(p[3]) ? parseFloat(p[3]) / 100 : parseFloat(p[3]));
      return [parseFloat(p[0]), parseFloat(p[1]), parseFloat(p[2]), a];
    }
    return null;
  }
  function hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, h = 0, s = 0, d = mx - mn;
    if (d) {
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60;
    }
    return [h, s, l];
  }
  function out(h, s, l, a) {
    a = Math.round(Math.max(0, Math.min(1, a)) * 1000) / 1000;
    return 'hsla(' + Math.round(h) + ',' + Math.round(s * 100) + '%,' + Math.round(Math.max(0, Math.min(1, l)) * 1000) / 10 + '%,' + a + ')';
  }
  var W = 'rgba(255,236,214,'; // warm white, for glass and lines
  var LOGO = '#F3EBE0';          // logos, and the text on sign-in pages, in dark mode
  // How one colour looks in dark mode, given what it's used for.
  function mapColour(c, role, inGradient) {
    var p = parse(c); if (!p) return c;
    var a = p[3]; if (a === 0) return c;
    var t = hsl(p[0], p[1], p[2]), H = t[0], S = t[1], L = t[2];
    var neutral = S < 0.42 || L > 0.86 || L < 0.16;
    var light = L >= 0.6;
    var warmH = (S < 0.08) ? 32 : H;
    if (role === 'text') {
      // faint text is lifted so it still reads on dark glass (at least about 4.5:1)
      if (neutral) return light ? out(28, 0.22, 0.09, a) : out(warmH, Math.min(S, 0.32), Math.max(0.74, 0.985 - 0.7 * L), a >= 0.9 ? a : 0.6 + 0.4 * a);
      return L < 0.55 ? out(H, Math.min(S, 0.75), Math.max(0.66, L + 0.3), a) : c;
    }
    if (role === 'bg') {
      if (neutral && light) {
        if (a >= 0.9) return out(28, 0.2, 0.085 + (L - 0.86) * 0.25, 1);
        return W + (Math.round((0.03 + a * 0.075) * 1000) / 1000) + ')';
      }
      if (neutral) {
        if (inGradient) return c; // dark shading (a phone bezel, a vignette) stays dark
        if (a < 0.8) return 'rgba(0,0,0,' + Math.min(a + 0.25, 0.82) + ')';
        return out(warmH, Math.min(S, 0.3), 0.97 - 0.8 * L, a);
      }
      if (L > 0.8) return out(H, S * 0.45, 0.16, Math.max(a, 0.6));
      if (L > 0.62) return out(H, S * 0.6, 0.3, a);
      return c;
    }
    if (role === 'line') {
      if (neutral) return W + (Math.round(Math.max(0.08, Math.min(0.22, light ? 0.06 + a * 0.1 : a * 1.1)) * 1000) / 1000) + ')';
      return L < 0.5 ? out(H, S, L + 0.25, a) : c;
    }
    if (role === 'auto') return neutral ? mapColour(c, 'bg', inGradient) : c;
    if (role === 'shadow') {
      if (neutral && light) return 'rgba(255,240,222,' + Math.round(a * 0.16 * 1000) / 1000 + ')';
      if (neutral) return 'rgba(0,0,0,' + Math.min(a * 2.4, 0.75) + ')';
      return c;
    }
    return c;
  }
  var COLOUR = /#[0-9a-f]{3,8}\b|rgba?\([^()]*\)|\b(?:white|black)\b/gi;
  function roleOf(prop) {
    prop = prop.toLowerCase();
    if (prop.slice(0, 2) === '--') {
      if (/line|border|stroke|rule|sep/.test(prop)) return 'line';
      if (/shadow/.test(prop)) return 'shadow';
      if (/ink|mute|text|fg|cream/.test(prop)) return 'text';
      return 'auto'; // unknown name: neutrals as surfaces; colours stay (each use is mapped where it's used)
    }
    if (prop === 'color' || prop === 'fill' || prop === 'caret-color' || prop === '-webkit-text-fill-color' || prop === 'stroke' || prop === 'text-decoration-color') return 'text';
    if (/^background/.test(prop) || prop === 'stop-color') return 'bg';
    if (/^border|^outline|column-rule/.test(prop)) return 'line';
    if (/shadow/.test(prop)) return 'shadow';
    return null;
  }
  // Root colour names with a clear job, set by hand rather than worked out.
  var VARS = {
    '--ink': '#F3EBE0', '--ink2': 'rgba(243,235,224,.80)', '--ink3': 'rgba(243,235,224,.64)', '--mute': 'rgba(243,235,224,.64)', '--muted': 'rgba(243,235,224,.64)',
    '--cream': '#1A140F', '--paper': '#15110D', '--line': 'rgba(255,232,205,.11)', '--kopi': '#F3EBE0',
    '--green': '#7FC29B', '--red': '#E07A6A', '--amber': '#E3A857', '--pandan': '#7FC29B', '--chilli': '#F08467',
    '--chilli-soft': 'rgba(224,122,106,.16)', '--pandan-soft': 'rgba(127,194,155,.14)',
    // Settle's names
    '--navy': '#C9956A', '--navy-700': '#DDB58C', '--navy-100': 'rgba(214,168,119,.14)', '--ember': '#F08467', '--sage': '#7FC29B',
    '--edge': 'rgba(255,232,205,.16)', '--solid': '#1C1712', '--rail': '#15110D', '--tint': 'rgba(255,236,214,.05)',
    '--white': 'rgba(255,236,214,.06)', '--pane': 'rgba(255,236,214,.06)', '--glass': 'rgba(255,236,214,.045)', '--glass-edge': 'rgba(255,232,205,.12)',
  };
  // Light values of the page's own colour names, so a colour used through a name is mapped by how it is used.
  var ROOTV = {};
  function collectRoot(rules) {
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      if (r.type === 1 && /^(?::root|html)\b/.test(r.selectorText || '') && r.style)
        for (var j = 0; j < r.style.length; j++) { var p = r.style[j]; if (p.slice(0, 2) === '--') ROOTV[p] = r.style.getPropertyValue(p).trim(); }
    }
  }
  function resolveVars(val, depth) {
    return val.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g, function (m, name, fb) {
      if (name in VARS) return m;                      // named by hand: keep the name, it has a dark value
      var v = ROOTV[name] != null ? ROOTV[name] : fb;
      if (v == null) return m;
      return depth < 4 && /var\(/.test(v) ? resolveVars(v, depth + 1) : v;
    });
  }
  function mapValue(prop, val) {
    if (prop in VARS) return VARS[prop];
    var role = roleOf(prop); if (!role) return null;
    if (prop.slice(0, 2) !== '--' && /var\(--/.test(val)) {
      var lit = resolveVars(val, 0);
      if (lit !== val) { COLOUR.lastIndex = 0; if (!COLOUR.test(lit)) { COLOUR.lastIndex = 0; return null; } COLOUR.lastIndex = 0; val = lit; }
    }
    // the café / wood background photos give way to the dark canvas and its light (see .mise-sky)
    if (/url\([^)]*(?:^|[\/-])(?:bg|think-bg|login-bg)\.(?:jpe?g|png|webp)/i.test(val)) return prop === 'background-image' ? 'none' : 'transparent';
    if (/url\(/i.test(val) && !/gradient/i.test(val)) return null; // other pictures stay
    if (!COLOUR.test(val)) { COLOUR.lastIndex = 0; return null; }
    COLOUR.lastIndex = 0;
    var grad = /gradient/i.test(val);
    var r = val.replace(COLOUR, function (c) { return mapColour(c, role, grad); });
    return r === val ? null : r;
  }

  // ---- light mode: faint text made darker ------------------------------------------------------
  // Mid-brown and see-through text (labels, hints, small print) is darkened so it reads on cream glass
  // at about 4.5:1 or better. Coloured text (red, green, amber) and light text on dark buttons stay.
  function lightText(c) {
    var p = parse(c); if (!p || p[3] === 0) return c;
    var t = hsl(p[0], p[1], p[2]), S = t[1], L = t[2], a = p[3];
    if (S >= 0.42 || L >= 0.6) return c;
    var nl = L > 0.34 ? 0.34 + (L - 0.34) * 0.3 : L, na = a < 0.86 ? Math.min(1, 0.42 + 0.55 * a) : a;
    if (Math.abs(nl - L) < 0.005 && Math.abs(na - a) < 0.005) return c;
    return out(S < 0.08 ? 32 : t[0], S, nl, na);
  }
  var LPRE = 'html:not([data-theme="dark"])', W_LPRE = ':where(' + LPRE + ')';
  function lscope(sel) {
    return sel.split(',').map(function (s) { s = s.trim(); if (/^:root\b/.test(s)) return LPRE + s.slice(5); if (/^html\b/.test(s)) return LPRE + s.slice(4); return W_LPRE + ' ' + s; }).join(',');
  }
  function lightRules(rules) {
    var css = '';
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      if (r.type === 1 && r.style && !KEEP.test(r.selectorText) && !/data-theme="?dark/.test(r.selectorText)) {
        var decl = '';
        for (var j = 0; j < r.style.length; j++) {
          var prop = r.style[j];
          if (!(prop === 'color' || prop === '-webkit-text-fill-color' || (prop.slice(0, 2) === '--' && roleOf(prop) === 'text'))) continue;
          var val = r.style.getPropertyValue(prop); if (/var\(|gradient|url\(/.test(val)) continue;
          var nv = val.replace(COLOUR, lightText); COLOUR.lastIndex = 0;
          if (nv !== val) decl += prop + ':' + nv + (r.style.getPropertyPriority(prop) ? ' !important' : '') + ';';
        }
        if (decl) css += lscope(r.selectorText) + '{' + decl + '}\n';
      } else if (r.cssRules && (r.type === 4 || r.type === 12)) {
        var inner = lightRules(r.cssRules);
        if (inner) css += '@' + (r.type === 4 ? 'media ' + r.media.mediaText : 'supports ' + r.conditionText) + '{' + inner + '}\n';
      }
    }
    return css;
  }

  // ---- turning each app's styles dark -----------------------------------------------------------
  var PRE = 'html[data-theme="dark"]';
  var SHORT = ['background', 'border', 'border-color', 'border-top', 'border-bottom', 'border-left', 'border-right', 'outline'];
  // Parts that are already dark by design (the MISE loading screen) stay as they are.
  var KEEP = /mise-loader|\.mise-keep|t-island|t-status/;
  // :where() adds no weight, so each dark rule ranks exactly like the rule it comes from
  // (and, coming later, wins over it). The app's more specific rules still win, as in light mode.
  var W_PRE = ':where(' + PRE + ')';
  function scope(sel) {
    return sel.split(',').map(function (s) {
      s = s.trim();
      // the page's own colour names (on :root / html) do need to outrank the light ones
      if (/^:root\b/.test(s)) return PRE + s.slice(5);
      if (/^html\b/.test(s)) return PRE + s.slice(4);
      return W_PRE + ' ' + s;
    }).join(',');
  }
  function darkRules(rules) {
    var css = '';
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      if (r.type === 1 && r.style && !KEEP.test(r.selectorText)) {
        var decl = '';
        var masked = /url\(/.test(r.style.getPropertyValue('mask-image') + r.style.getPropertyValue('-webkit-mask-image'));
        for (var j = 0; j < r.style.length; j++) {
          var prop = r.style[j], val = r.style.getPropertyValue(prop);
          var nv = masked && prop === 'background-color' && val && val !== 'transparent' ? LOGO : mapValue(prop, val);
          if (nv != null) decl += prop + ':' + nv + (r.style.getPropertyPriority(prop) ? ' !important' : '') + ';';
        }
        // shorthands written with a colour name (background: color-mix(var(--accent) …)) aren't split into parts
        for (var k = 0; k < SHORT.length; k++) {
          var sv = r.style.getPropertyValue(SHORT[k]);
          if (sv && /var\(/.test(sv)) { var snv = mapValue(SHORT[k], sv); if (snv != null) decl += SHORT[k] + ':' + snv + (r.style.getPropertyPriority(SHORT[k]) ? ' !important' : '') + ';'; }
        }
        if (decl) css += scope(r.selectorText) + '{' + decl + '}\n';
      } else if (r.cssRules && (r.type === 4 || r.type === 12)) { // @media, @supports
        var inner = darkRules(r.cssRules);
        if (inner) css += '@' + (r.type === 4 ? 'media ' + r.media.mediaText : 'supports ' + r.conditionText) + '{' + inner + '}\n';
      }
    }
    return css;
  }
  var newSet = function () { return typeof WeakSet === 'function' ? new WeakSet() : { has: function () { return false; }, add: function () {} }; };
  var done = newSet();
  var gen = null;
  function processSheets() {
    if (!gen) { gen = document.createElement('style'); gen.id = 'mise-dark-gen'; document.head.appendChild(gen); }
    var css = '', waiting = 0;
    for (var k = 0; k < document.styleSheets.length; k++) {
      var s0 = document.styleSheets[k]; if (s0.ownerNode === gen || s0.ownerNode === base) continue;
      try { if (s0.cssRules) collectRoot(s0.cssRules); } catch (e) {}
    }
    for (var i = 0; i < document.styleSheets.length; i++) {
      var sh = document.styleSheets[i];
      if (sh.ownerNode === gen || sh.ownerNode === base || done.has(sh)) continue;
      var rules; try { rules = sh.cssRules; } catch (e) { continue; } // fonts from other sites
      if (!rules) { waiting++; continue; }
      done.add(sh); css += darkRules(rules) + lightRules(rules);
    }
    if (css) gen.appendChild(document.createTextNode(css));
    return waiting;
  }

  // ---- colours written straight onto elements (style="...", SVG fill) ---------------------------
  var saved = typeof WeakMap === 'function' ? new WeakMap() : null;
  var LOGO_IMG = /(?:\/brand\/|\/mise[-\w]*|\/word-[\w]+|logo[-\w]*)\.svg(?:\?|$)/i;
  function darkEl(el) {
    if (!saved || el.nodeType !== 1) return;
    if (el.tagName === 'IMG' && LOGO_IMG.test(el.getAttribute('src') || '') && !el.hasAttribute('data-keep') && !el.__miseLogo) {
      var u = 'url("' + el.src + '")';
      el.__miseLogo = true; el.classList.add('mise-logo-dark');
      el.style.setProperty('-webkit-mask', u + ' center/contain no-repeat'); el.style.setProperty('mask', u + ' center/contain no-repeat');
      el.__miseStyle = el.getAttribute('style');
    }
    var st = el.getAttribute && el.getAttribute('style');
    if (st && /#[0-9a-f]{3}|rgb|white|black/i.test(st) && !saved.has(el)) {
      var changed = {};
      for (var i = 0; i < el.style.length; i++) {
        var prop = el.style[i], nv = mapValue(prop, el.style.getPropertyValue(prop));
        if (nv != null) changed[prop] = el.style.getPropertyValue(prop);
      }
      for (var k in changed) el.style.setProperty(k, mapValue(k, changed[k]));
      if (Object.keys(changed).length) { saved.set(el, changed); el.__miseStyle = el.getAttribute('style'); }
    }
    if (el.namespaceURI === 'http://www.w3.org/2000/svg') {
      ['fill', 'stroke'].forEach(function (at) {
        var v = el.getAttribute(at);
        if (v && /^#|^rgb|^white$|^black$/i.test(v) && v !== el.getAttribute('data-mise-' + at + '-dark')) {
          var nv = mapColour(v, 'text');
          if (nv !== v) { el.setAttribute('data-mise-' + at, v); el.setAttribute('data-mise-' + at + '-dark', nv); el.setAttribute(at, nv); }
        }
      });
    }
  }
  function lightEl(el) {
    if (el.__miseLogo) { el.__miseLogo = false; el.classList.remove('mise-logo-dark'); el.style.removeProperty('-webkit-mask'); el.style.removeProperty('mask'); }
    if (saved && saved.has(el)) { var c = saved.get(el); for (var k in c) el.style.setProperty(k, c[k]); saved.delete(el); }
    ['fill', 'stroke'].forEach(function (at) { var o = el.getAttribute && el.getAttribute('data-mise-' + at); if (o) { el.setAttribute(at, o); el.removeAttribute('data-mise-' + at); el.removeAttribute('data-mise-' + at + '-dark'); } });
  }
  function walk(root, fn) { if (root.nodeType !== 1) return; fn(root); var all = root.querySelectorAll('[style],img,svg [fill],svg [stroke],svg[fill]'); for (var i = 0; i < all.length; i++) fn(all[i]); }
  var mo = null;
  function watch(on) {
    if (on && !mo && window.MutationObserver) {
      mo = new MutationObserver(function (list) {
        var sheets = false;
        list.forEach(function (m) {
          if (m.type === 'attributes') {
            var t = m.target;
            if (m.attributeName === 'style') {
              if (t.getAttribute('style') === t.__miseStyle) return; // our own change
              if (saved && saved.has(t)) saved.delete(t); // the app restyled it: map its new colours
            }
            darkEl(t); return;
          }
          m.addedNodes.forEach(function (n) { if (n.nodeName === 'STYLE' || n.nodeName === 'LINK') sheets = true; else walk(n, darkEl); });
        });
        if (sheets) setTimeout(processSheets, 0);
      });
      mo.observe(DOC, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'fill', 'stroke'] });
    } else if (!on && mo) { mo.disconnect(); mo = null; }
  }

  // ---- the parts written by hand: canvas, light, photos, the switch -----------------------------
  var BASE = [
    PRE + '{color-scheme:dark;background:#0E0B09}',
    PRE + ' body{background:#0E0B09!important;color:#F3EBE0}',
    PRE + '.mise-loading body{opacity:0}',
    PRE + ' body{transition:opacity .18s ease}',
    // the café photo gives way to the dark canvas with one soft amber light and a long arc of light
    PRE + ' .bgphoto{background:transparent!important}',
    PRE + ' .bgphoto::after{display:none}',
    '.mise-sky{display:none}',
    PRE + ' .mise-sky{display:block;position:fixed;inset:0;pointer-events:none;z-index:-1;' +
      'background:radial-gradient(30vw 62vh at 50% -10%,rgba(255,196,140,.15),transparent 70%),' +
      'radial-gradient(70vw 55vw at -12% 118%,rgba(255,196,140,.10),transparent 60%),' +
      'linear-gradient(158deg,transparent 60%,rgba(255,196,140,.045) 67%,rgba(255,196,140,.11) 68.6%,rgba(255,196,140,.035) 70.2%,transparent 77%)}',
    PRE + ' img[src*="bg.jpg"]{opacity:0}',
    PRE + ' ::selection{background:rgba(214,168,119,.35)}',
    PRE + ' input::placeholder,' + PRE + ' textarea::placeholder{color:rgba(243,235,224,.52)}',
    PRE + ' input,' + PRE + ' select,' + PRE + ' textarea{color-scheme:dark}',
    PRE + ' :focus-visible{outline-color:#D6A877}',
    // logos are drawn in one warm white (the image becomes a mask filled with that colour)
    PRE + ' img.mise-logo-dark{background:' + LOGO + '!important;object-position:-99999px 0;filter:none!important}',
    // sign-in pages: every word in the logo's colour (smaller lines a little softer)
    PRE + ' .gl-on,' + PRE + ' .gl-card,' + PRE + ' .gl-side,' + PRE + ' .gl-card h1,' + PRE + ' .gl-side h2,' + PRE + ' .gl-tile b,' + PRE + ' .gl-field span,' + PRE + ' .gl-chip,' + PRE + ' .gl-note a,' + PRE + ' .gl-who b,' + PRE + ' .gl-app b{color:' + LOGO + '!important}',
    PRE + ' .gl-side p,' + PRE + ' .gl-tile span,' + PRE + ' .gl-card .gl-sub,' + PRE + ' .gl-note,' + PRE + ' .gl-foot,' + PRE + ' .gl-who,' + PRE + ' .gl-app span{color:rgba(243,235,224,.82)!important}',
    PRE + ' .gl-field input{color:' + LOGO + '!important}',
    PRE + ' .gl-lock{background:' + LOGO + '!important}',
    // the switch
    '.mise-theme-btn{width:36px;height:36px;flex:none;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;' +
      'border:1px solid rgba(62,54,46,.16);background:rgba(255,255,255,.55);color:#3E362E;-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);transition:background .2s,transform .15s}',
    '.mise-theme-btn:hover{transform:scale(1.06)}',
    '.mise-theme-btn svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}',
    PRE + ' .mise-theme-btn{border-color:rgba(255,232,205,.18);background:rgba(255,236,214,.07);color:#F3EBE0}',
    '.mise-theme-btn.in-bar{margin:0 6px}',
    '.mise-theme-btn.float{position:fixed;z-index:9990;right:14px;bottom:14px;box-shadow:0 8px 24px rgba(0,0,0,.18)}',
    // rail names (see above): the old fade-in tooltips give way to the slide-out
    '.rail a::after,.rail button::after,.t-rail a::after,aside.sidebar .sb-nav a::after{display:none!important}',
    '.mise-railtip{position:fixed;z-index:9995;pointer-events:none;padding:8px 14px;border-radius:999px;white-space:nowrap;font:600 13px/1 "Plus Jakarta Sans",system-ui,sans-serif;letter-spacing:.01em;' +
      'color:#FAF6F0;background:rgba(62,54,46,.92);box-shadow:0 10px 26px rgba(62,54,46,.28);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);' +
      'opacity:0;transform:translate(-14px,-50%) scaleX(.92);transform-origin:left center;clip-path:inset(0 100% 0 0 round 999px);' +
      'transition:opacity .14s ease,transform .26s cubic-bezier(.2,.85,.25,1),clip-path .26s cubic-bezier(.2,.85,.25,1)}',
    '.mise-railtip.show{opacity:1;transform:translate(0,-50%);clip-path:inset(0 0 0 0 round 999px)}',
    PRE + ' .mise-railtip{color:#F3EBE0;background:rgba(28,22,17,.94);border:1px solid rgba(255,232,205,.14);box-shadow:inset 0 1px 0 rgba(255,240,222,.08),0 12px 30px rgba(0,0,0,.55)}',
    '@media (prefers-reduced-motion:reduce){.mise-railtip{transition:opacity .1s;clip-path:none;transform:translate(0,-50%)}}',
    '@media print{' + PRE + '{color-scheme:light}}',
    // headlines: lines of even length, long words (outlet names, emails) break instead of spilling out
    'h1,h2,h3,h4,.h1,.h2,.title,.stitle{text-wrap:balance;overflow-wrap:break-word;word-break:normal;hyphens:manual;min-width:0}',
    'p,li,.sub,.note,figcaption{text-wrap:pretty;overflow-wrap:break-word}',
  ].join('\n');
  var base = document.createElement('style'); base.id = 'mise-dark-base'; base.textContent = BASE;
  (document.head || DOC).appendChild(base);

  var SUN = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>';
  var btns = [];
  function paintButtons() {
    var d = mode() === 'dark';
    btns.forEach(function (b) { b.innerHTML = d ? SUN : MOON; b.title = d ? 'Switch to light mode' : 'Switch to dark mode'; b.setAttribute('aria-label', b.title); b.setAttribute('aria-pressed', d ? 'true' : 'false'); });
  }
  function makeButton(slot) {
    var b = document.createElement('button'); b.type = 'button'; b.className = 'mise-theme-btn' + (slot ? ' in-bar' : ' float');
    b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); api.toggle(); });
    (slot || document.body).appendChild(b); btns.push(b); paintButtons(); return b;
  }
  function placeButtons() {
    btns = btns.filter(function (b) { return b.isConnected; }); // the app redrew its header
    var slots = document.querySelectorAll('[data-mise-theme-slot]:not([data-mise-filled])');
    for (var i = 0; i < slots.length; i++) { slots[i].setAttribute('data-mise-filled', '1'); makeButton(slots[i]); }
    if (SW_HOST) {
      var hosts = document.querySelectorAll(SW_HOST);
      for (var h = 0; h < hosts.length; h++) {
        if (hosts[h].querySelector('.mise-theme-btn')) continue;
        var b = makeButton(hosts[h]); var ref = SW_BEFORE ? hosts[h].querySelector(':scope > ' + SW_BEFORE) : null;
        if (ref) hosts[h].insertBefore(b, ref);
      }
    }
    if (!btns.length && document.body && !DOC.hasAttribute('data-mise-theme-noswitch')) makeButton(null);
    // an app that adds its own slot later takes the switch over from the floating one
    var fl = btns.filter(function (b) { return b.classList.contains('float'); });
    if (fl.length && btns.length > fl.length) fl.forEach(function (b) { b.remove(); btns.splice(btns.indexOf(b), 1); });
  }

  // ---- left-rail names: hovering an icon slides its name out to the right ------------------------
  var RAIL = '.rail a,.rail button,.t-rail a,aside.sidebar .sb-nav a';
  var tip = null, tipFor = null;
  function railLabel(el) {
    return el.getAttribute('data-tip') || el.getAttribute('data-label') || el.getAttribute('aria-label') || el.getAttribute('title') || (el.textContent || '').replace(/\s+/g, ' ').trim();
  }
  function showTip(el) {
    var t = railLabel(el); if (!t) return;
    if (!tip) { tip = document.createElement('div'); tip.className = 'mise-railtip'; tip.setAttribute('aria-hidden', 'true'); document.body.appendChild(tip); }
    if (el.hasAttribute('title')) { el.setAttribute('data-tip', el.getAttribute('title')); el.removeAttribute('title'); } // no second, native tooltip
    var r = el.getBoundingClientRect(), rail = el.closest('.rail,.t-rail,aside.sidebar');
    var left = (rail ? rail.getBoundingClientRect().right : r.right) + 10;
    tip.textContent = t; tip.style.left = left + 'px'; tip.style.top = (r.top + r.height / 2) + 'px';
    tip.classList.remove('show'); void tip.offsetWidth; tip.classList.add('show'); tipFor = el;
  }
  function hideTip(el) { if (tip && (!el || el === tipFor)) { tip.classList.remove('show'); tipFor = null; } }
  document.addEventListener('pointerover', function (e) { if (e.pointerType === 'touch') return; var el = e.target.closest && e.target.closest(RAIL); if (el && el !== tipFor) showTip(el); });
  document.addEventListener('pointerout', function (e) { var el = e.target.closest && e.target.closest(RAIL); if (el && !(e.relatedTarget && el.contains(e.relatedTarget))) hideTip(el); });
  document.addEventListener('focusin', function (e) { var el = e.target.closest && e.target.closest(RAIL); if (el && el.matches(':focus-visible')) showTip(el); });
  document.addEventListener('focusout', function () { hideTip(); });
  window.addEventListener('scroll', function () { hideTip(); }, true);
  document.addEventListener('click', function () { hideTip(); });

  // ---- applying ---------------------------------------------------------------------------------
  function apply() {
    var d = mode() === 'dark';
    DOC.setAttribute('data-theme', d ? 'dark' : 'light');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) { if (!meta.hasAttribute('data-light')) meta.setAttribute('data-light', meta.content); meta.content = d ? '#0E0B09' : meta.getAttribute('data-light'); }
    if (document.body) {
      if (d) { processSheets(); walk(document.body, darkEl); } else walk(document.body, lightEl);
      watch(d);
    }
    paintButtons();
    try { window.dispatchEvent(new CustomEvent('mise-theme', { detail: { mode: d ? 'dark' : 'light' } })); } catch (e) {}
  }
  var api = window.MiseTheme = {
    mode: mode,
    choice: function () { return choice; },
    set: function (v) { choice = v === 'light' || v === 'dark' ? v : 'auto'; saveChoice(choice); apply(); },
    toggle: function () { api.set(mode() === 'dark' ? 'light' : 'dark'); },
    refresh: function () { processSheets(); if (mode() === 'dark') walk(document.body, darkEl); placeButtons(); },
    // For pages that rebuild the whole document (Punch's phone frame): put the theme back.
    reattach: function () {
      if (!base.isConnected) (document.head || DOC).appendChild(base);
      gen = null; done = newSet(); btns = [];
      if (mo) { mo.disconnect(); mo = null; }
      ready();
    },
  };
  if (sys.addEventListener) sys.addEventListener('change', function () { if (choice === 'auto') apply(); });
  // another tab or app changed it
  window.addEventListener('focus', function () { var c = readChoice(); if (c !== choice) { choice = c; apply(); } });

  DOC.setAttribute('data-theme', mode());
  if (mode() === 'dark') DOC.classList.add('mise-loading');

  // ---- matching corners -------------------------------------------------------------------------
  // A rounded box inside a rounded box should follow the same curve: inner radius = outer radius
  // minus the gap between them. This runs after each redraw and fixes any inner corner that is off
  // by more than 2px, so every card, button and tile in every MISE app nests cleanly.
  // Put data-mise-corners="off" on anything that should keep its own corners.
  var CORNERS = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'];
  function eff(r, w, h) { return Math.min(parseFloat(r) || 0, w / 2, h / 2); }
  function fixCorners(root) {
    var all = (root || document.body).querySelectorAll('*'), n = all.length;
    if (n > 6000) return; // very long pages: leave as written
    for (var i = 0; i < n; i++) {
      var par = all[i];
      if (!par.firstElementChild || par.closest('[data-mise-corners="off"],.mise-keep,svg')) continue;
      var ps = getComputedStyle(par); if (ps.display === 'none' || ps.display === 'contents') continue;
      var prad = CORNERS.map(function (c) { return parseFloat(ps['border' + c + 'Radius']) || 0; });
      if (prad[0] + prad[1] + prad[2] + prad[3] < 8) continue;
      if (ps.overflow === 'hidden' && ps.paddingTop === '0px' && ps.paddingLeft === '0px') continue; // a clipped box with no gap already trims its children
      var pb = par.getBoundingClientRect(); if (pb.width < 24 || pb.height < 24) continue;
      var bw = parseFloat(ps.borderLeftWidth) || 0;
      // children that sit in one of the parent's corners get radius = outer radius minus the gap;
      // their look-alike siblings (same tag and class) take the same radius so a row of cards stays even
      var targets = {}, kids = [], needOuter = 0;
      for (var ch = par.firstElementChild; ch; ch = ch.nextElementSibling) {
        if (ch.getAttribute('data-mise-corners') === 'off') continue;
        var cs = getComputedStyle(ch);
        if (cs.position === 'absolute' || cs.position === 'fixed' || cs.display === 'none' || cs.display === 'contents') continue;
        var cb = ch.getBoundingClientRect(); if (cb.width < 16 || cb.height < 16) continue;
        var cur = Math.max.apply(null, CORNERS.map(function (c) { return parseFloat(cs['border' + c + 'Radius']) || 0; }));
        if (!cur) continue;                                        // square children (rows, dividers) stay square
        if (cur >= Math.min(cb.width, cb.height) / 2 - 1) continue; // pills stay pills (chips, tabs, round buttons)
        var key = ch.tagName + '.' + (typeof ch.className === 'string' ? ch.className.trim().split(/\s+/).sort().join('.') : '');
        kids.push([ch, key, cur]);
        var gaps = [[cb.left - pb.left, cb.top - pb.top], [pb.right - cb.right, cb.top - pb.top], [pb.right - cb.right, pb.bottom - cb.bottom], [cb.left - pb.left, pb.bottom - cb.bottom]];
        for (var k = 0; k < 4; k++) {
          var gx = gaps[k][0] - bw, gy = gaps[k][1] - bw, outer = eff(prad[k], pb.width, pb.height);
          if (outer < 6 || gx < -1 || gy < -1 || gx > outer || gy > outer) continue; // not in this corner
          var g = Math.max(gx, gy), want = Math.round(outer - g);
          // a wide gap would make the inner corners too sharp: round the outer box more instead
          if (want < Math.max(8, cur * 0.6)) { needOuter = Math.max(needOuter, Math.round(cur + g)); continue; }
          targets[key] = targets[key] == null ? want : Math.min(targets[key], want);
        }
      }
      var pmax = Math.max.apply(null, prad);
      if (needOuter > pmax + 2 && pmax < Math.min(pb.width, pb.height) / 2 - 1) { par.style.setProperty('border-radius', Math.min(needOuter, 48) + 'px'); continue; }
      for (var q = 0; q < kids.length; q++) {
        var t = targets[kids[q][1]];
        if (t != null && Math.abs(kids[q][2] - t) > 2) kids[q][0].style.setProperty('border-radius', t + 'px');
      }
    }
  }
  var cornerTimer = null;
  function cornersSoon() { if (cornerTimer) return; cornerTimer = setTimeout(function () { cornerTimer = null; try { fixCorners(); fixCorners(); } catch (e) {} }, 120); }
  function watchCorners() {
    cornersSoon();
    window.addEventListener('resize', cornersSoon);
    if (window.MutationObserver) new MutationObserver(function (list) {
      for (var i = 0; i < list.length; i++) { var t = list[i].target; if (t.nodeType === 1 && t.id !== 'mise-dark-gen' && !(t.closest && t.closest('.mise-railtip'))) { cornersSoon(); return; } }
    }).observe(document.body, { childList: true, subtree: true });
  }
  function ready() {
    if (!document.querySelector('.mise-sky')) { var sky = document.createElement('div'); sky.className = 'mise-sky'; sky.setAttribute('aria-hidden', 'true'); document.body.insertBefore(sky, document.body.firstChild); }
    apply(); placeButtons();
    watchCorners();
    // stylesheets still loading: finish when they arrive, and never keep the page hidden for long
    var links = document.querySelectorAll('link[rel="stylesheet"]');
    for (var i = 0; i < links.length; i++) links[i].addEventListener('load', function () { if (mode() === 'dark') processSheets(); }, { once: true });
    var show = function () { DOC.classList.remove('mise-loading'); };
    if (processSheets() === 0) requestAnimationFrame(show); else setTimeout(show, 400);
    setTimeout(show, 900);
    setTimeout(placeButtons, 1200); // apps that draw their header after loading
    // keep the switch in the header when the app redraws it
    if (SW_HOST && window.MutationObserver && !window.__miseSwObs) {
      var pending = false;
      window.__miseSwObs = new MutationObserver(function () {
        if (pending) return; pending = true;
        requestAnimationFrame(function () { pending = false; if (!document.querySelector(SW_HOST + ' .mise-theme-btn') && document.querySelector(SW_HOST)) placeButtons(); });
      });
      window.__miseSwObs.observe(document.body, { childList: true, subtree: true });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})();
