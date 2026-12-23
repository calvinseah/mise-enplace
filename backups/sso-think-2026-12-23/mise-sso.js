// MISE single sign-on, shared by every MISE app (the same file is in each one).
//
// Signing in on the MISE sign-in page (Order, which holds the master list of logins) gives the
// browser one sealed pass, "mise_sso", for every *.hellomise.ai address. Each app reads the pass,
// checks its seal with MISE_SSO_SECRET (the same value on every Railway service), finds its own
// user with the same email and signs them in. Each app keeps its own roles and permissions:
// a pass only gets someone into an app where they already have an active login.
//
// Signing out of any app removes the pass, and every app then ends the sessions that came from it.
// Without MISE_SSO_SECRET (32+ characters) all of this is switched off and each app works as before.
const crypto = require('crypto');

const NAME = 'mise_sso';
const HOURS = 12;
const LOGIN = (process.env.MISE_SSO_LOGIN || 'https://order.hellomise.ai/sso').replace(/\/$/, '');

const secret = () => process.env.MISE_SSO_SECRET || '';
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
  const body = Buffer.from(JSON.stringify({ e: String(user.email).trim().toLowerCase(), n: String(user.name || ''), x: Date.now() + HOURS * 3600e3 })).toString('base64url');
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
  return { email: p.e, name: p.n || '', exp: p.x };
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

module.exports = { NAME, HOURS, on, issue, read, clear, safeNext, loginUrl, LOGIN };
