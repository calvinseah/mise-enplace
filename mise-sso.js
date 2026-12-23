// MISE single sign-on, shared by every MISE app (the same file is in each one).
//
// Signing in on the MISE sign-in page (Think, which holds the master list of logins) gives the
// browser one sealed pass, "mise_sso", for every *.hellomise.ai address. Each app reads the pass,
// checks its seal with MISE_SSO_SECRET (the same value on every Railway service), finds its own
// user with the same email and signs them in. Each app keeps its own roles and permissions:
// a pass only gets someone into an app where they already have an active login.
//
// Signing out of any app removes the pass, and every app then ends the sessions that came from it.
//
// Module access: each master login in Think has ticks for the apps it may open (Think, Order, Punch,
// Procure, Settle). Every app asks Think for the person's ticks (cached for a minute), so unticking
// an app or switching someone off takes effect within a minute, in every app. The owner has them all.
// Without MISE_SSO_SECRET (32+ characters) all of this is switched off and each app works as before.
const crypto = require('crypto');

const APPS = ['think', 'order', 'punch', 'procure', 'settle'];

const NAME = 'mise_sso';
const HOURS = 12;
const LOGIN = (process.env.MISE_SSO_LOGIN || 'https://think.hellomise.ai/sso').replace(/\/$/, '');

const secret = () => String(process.env.MISE_SSO_SECRET || '').trim(); // a pasted line break or space doesn't count
const on = () => secret().length >= 32;
const seal = (body) => crypto.createHmac('sha256', secret()).update(body).digest('base64url');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function cookieOf(req, name) {
  const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]*)').exec(req.headers.cookie || '');
  return m ? decodeURIComponent(m[1]) : '';
}
// The pass works across hellomise.ai; anywhere else (a laptop, a test) it stays on that one address.
function domainFor(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0].toLowerCase();
  return /(^|\.)hellomise\.ai$/.test(host) ? '.hellomise.ai' : '';
}
function cookieLine(req, value, maxAgeSec) {
  const secure = process.env.NODE_ENV === 'production' || req.secure || req.headers['x-forwarded-proto'] === 'https';
  const d = domainFor(req);
  return NAME + '=' + encodeURIComponent(value) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAgeSec + (d ? '; Domain=' + d : '') + (secure ? '; Secure' : '');
}
function addCookie(res, line) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, line) : line);
}

// Make a pass for { email, name } and put it on the response.
function issue(req, res, user) {
  if (!on() || !user || !user.email) return false;
  const body = Buffer.from(JSON.stringify({ e: String(user.email).trim().toLowerCase(), n: String(user.name || ''), a: user.apps ? [].concat(user.apps) : APPS, x: Date.now() + HOURS * 3600e3 })).toString('base64url');
  addCookie(res, cookieLine(req, body + '.' + seal(body), HOURS * 3600));
  return true;
}
// The pass on this request, if it is genuine and current: { email, name, exp }. Otherwise null.
function read(req) {
  if (!on()) return null;
  const raw = cookieOf(req, NAME); if (!raw) return null;
  const [body, sig] = raw.split('.');
  if (!body || !sig || !same(sig, seal(body))) return null;
  let p; try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (e) { return null; }
  if (!p || !p.e || !(p.x > Date.now())) return null;
  return { email: p.e, name: p.n || '', apps: Array.isArray(p.a) ? p.a : APPS, exp: p.x };
}
// Sign out everywhere: remove the pass.
function clear(req, res) { addCookie(res, cookieLine(req, '', 0)); }

// Only send people back to MISE addresses (or a path on this app) after signing in.
function safeNext(next) {
  const s = String(next || '');
  if (/^\/(?!\/)/.test(s)) return s;
  try { const u = new URL(s); return u.protocol === 'https:' && /(^|\.)hellomise\.ai$/.test(u.hostname) ? u.href : ''; } catch (e) { return ''; }
}
// Where an app sends someone to sign in with MISE, coming back to `back` afterwards.
const loginUrl = (back) => LOGIN + (back ? '?next=' + encodeURIComponent(back) : '');

// A key only MISE apps can make (from MISE_SSO_SECRET), so Think and Order know a request really comes from one of them.
const appKey = (app) => crypto.createHmac('sha256', secret()).update('mise-app:' + app).digest('base64url');
const fromApp = (req, app) => on() && same(req.headers['x-mise-app'] || '', app + '.' + appKey(app));

// What Think says about this email right now: { known, active, apps }. Known = there is a master login for it.
// Cached for a minute. If Think can't be reached, returns null and the caller decides.
const HUB = (() => { try { return new URL(LOGIN).origin; } catch (e) { return 'https://think.hellomise.ai'; } })();
const cache = new Map();
async function lookup(app, email) {
  email = String(email || '').trim().toLowerCase();
  if (!on() || !email) return null;
  const hit = cache.get(email);
  if (hit && hit.t > Date.now() - 60e3) return hit.v;
  try {
    const r = await fetch(HUB + '/api/sso/access?email=' + encodeURIComponent(email), { headers: { 'x-mise-app': app + '.' + appKey(app) }, signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error('Think said ' + r.status);
    const v = await r.json();
    cache.set(email, { t: Date.now(), v }); if (cache.size > 2000) cache.delete(cache.keys().next().value);
    return v;
  } catch (e) { return hit ? hit.v : null; }
}
// May this email use this app? Someone with no master login isn't limited here (their own app login decides).
// When Think can't be reached: the pass's own ticks if there is one, otherwise let them carry on.
async function allowed(app, email, pass) {
  const v = await lookup(app, email);
  if (!v) return pass ? pass.apps.includes(app) : true;
  if (!v.known) return true;
  return !!v.active && v.apps.includes(app);
}

module.exports = { NAME, HOURS, APPS, on, issue, read, clear, safeNext, loginUrl, LOGIN, appKey, fromApp, lookup, allowed };
