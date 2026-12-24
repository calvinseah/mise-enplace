'use strict';
require('dotenv').config();

if (!process.env.ENCRYPTION_KEY || process.env.ENCRYPTION_KEY.startsWith('change-this')) {
  console.warn('\n⚠️  WARNING: ENCRYPTION_KEY is not set or default. Change it before storing real data.\n');
}

const express = require('express');
const session = require('express-session');
const path    = require('path');
const { initDB, syncAdminPassword, run: dbRun, get: dbGet } = require('./database');

const app  = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '4mb' }));            // raised for leave-document attachments (base64)
app.use(express.urlencoded({ extended: true, limit: '4mb' }));
// ── Persistent session store ─────────────────────────────────────────────────
// Sessions are stored in the app's SQLite DB (which persists across deploys),
// so restarting or redeploying the server no longer logs everyone out.
class DBSessionStore extends session.Store {
  get(sid, cb) {
    try {
      const row = dbGet('SELECT data, expires FROM sessions WHERE sid=?', [sid]);
      if (!row) return cb(null, null);
      if (row.expires && row.expires < Date.now()) {
        dbRun('DELETE FROM sessions WHERE sid=?', [sid]);
        return cb(null, null);
      }
      cb(null, JSON.parse(row.data));
    } catch (e) { cb(e); }
  }
  set(sid, sess, cb) {
    try {
      const expires = (sess.cookie && sess.cookie.expires)
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + 8 * 60 * 60 * 1000;
      dbRun('INSERT OR REPLACE INTO sessions (sid, data, expires) VALUES (?,?,?)', [sid, JSON.stringify(sess), expires]);
      cb(null);
    } catch (e) { cb(e); }
  }
  destroy(sid, cb) {
    try { dbRun('DELETE FROM sessions WHERE sid=?', [sid]); cb(null); } catch (e) { cb(e); }
  }
  // No-op: avoid re-serialising the whole DB on every request.
  touch(sid, sess, cb) { if (cb) cb(null); }
}

app.use(session({
  store: new DBSessionStore(),
  secret: process.env.SESSION_SECRET || 'mise-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 8 * 60 * 60 * 1000 },
}));

// ── MISE sign-in pass (see mise-sso.js) ───────────────────────────────────────
// A valid pass signs in the active login with the same email. A session that came from the pass ends
// when the pass is gone (signed out in any MISE app) or belongs to someone else.
const sso = require('./mise-sso');
app.use(async (req, res, next) => {
  if (!sso.on() || !req.session) return next();
  try {
    const pass = sso.read(req);
    const cur = req.session.user;
    if (cur && cur.viaSso && (!pass || pass.email !== cur.email)) delete req.session.user;
    // The Punch tick in Think › Team & access (checked with Think, at most once a minute per person).
    const u = req.session.user;
    if (u && u.email && !(await sso.allowed('punch', u.email, u.viaSso ? pass : null))) delete req.session.user;
    if (!req.session.user && pass && (await sso.allowed('punch', pass.email, pass))) {
      const row = dbGet(`SELECT * FROM users WHERE is_active=1 AND (lower(email)=? OR lower(username)=?) ORDER BY (lower(email)=?) DESC LIMIT 1`, [pass.email, pass.email, pass.email]);
      if (row) req.session.user = { ...require('./routes/auth').sessionUserFor(row), email: pass.email, viaSso: true };
    }
    next();
  } catch (e) { next(e); }
});

// ── Auth helpers ──────────────────────────────────────────────────────────────
function getUser(req)    { return req.session?.user || null; }
function isAdmin(req)    { return getUser(req)?.role === 'admin'; }
function isManager(req)  { const r = getUser(req)?.role; return r === 'admin' || r === 'manager'; }

// Redirect to login if not authenticated
function requireAuth(req, res, next) {
  if (isManager(req)) return next();
  res.redirect('/login?next=' + encodeURIComponent(req.path));
}

// Admin-only page redirect
function requireAdmin(req, res, next) {
  if (isAdmin(req)) return next();
  if (isManager(req)) return res.redirect('/dashboard?error=access');
  res.redirect('/login?next=' + encodeURIComponent(req.path));
}

// API: must be authenticated
function requireAuthAPI(req, res, next) {
  if (isManager(req)) return next();
  res.status(401).json({ error: 'Unauthorised. Please log in.' });
}

// API: admin only
function requireAdminAPI(req, res, next) {
  if (isAdmin(req)) return next();
  res.status(403).json({ error: 'Admin access required.' });
}

// API: filter outlet access for managers
function outletFilter(req) {
  const user = getUser(req);
  if (!user) return null;
  if (user.role === 'admin') return null; // no filter
  return user.outlets || [];
}

// Expose user info to all routes
app.use((req, res, next) => {
  res.locals.user = getUser(req);
  next();
});

// ── Static ────────────────────────────────────────────────────────────────────
// Pages, scripts and styles are sent compressed. Fonts and pictures are kept by the browser for 30 days,
// scripts and styles for 10 minutes, so moving between pages doesn't fetch them all again.
// Pages themselves are always checked, so a deploy shows straight away.
try { app.use(require('compression')()); } catch (e) { console.warn('compression unavailable, serving uncompressed:', e.message); }
const LONG = /\.(woff2?|ttf|otf|jpe?g|png|gif|webp|ico|svg)$/i, SHORT = /\.(css|js|json|webmanifest)$/i;
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, file) {
    if (LONG.test(file)) res.setHeader('Cache-Control', 'public, max-age=2592000');
    else if (SHORT.test(file)) res.setHeader('Cache-Control', 'public, max-age=600');
    else res.setHeader('Cache-Control', 'no-cache');
  },
}));

// ── Auth routes (public) ──────────────────────────────────────────────────────
const authRoutes = require('./routes/auth');
// User management is admin only. This check has to come before the /api/auth routes, which include
// /users: mounted after them (as it was), it never ran and the user list was open to anyone.
app.use('/api/auth/users', requireAuthAPI, requireAdminAPI);
app.use('/api/auth', authRoutes);
// Read-only figures for MISE Think. Own key; off unless THINK_KEY is set.
app.use('/api/think', require('./routes/think'));
// Read-only feed for MISE Cook: recipe book, staff names and the PIN check. Only answers MISE Cook.
app.use('/api/cook', require('./routes/cook'));

// ── Route imports ─────────────────────────────────────────────────────────────
const attendanceRoutes    = require('./routes/attendance');
const staffRoutes         = require('./routes/staff');
const payslipRoutes       = require('./routes/payslip');
const applicationRoutes   = require('./routes/applications');
const companyRoutes        = require('./routes/companies');
const contractRoutes       = require('./routes/contracts');
const leaveRoutes          = require('./routes/leave');
const facilitiesRoutes     = require('./routes/facilities');
const { router: auditRoutes } = require('./routes/audit');
const maiseKbRoutes = require('./routes/maiseKb');
const recipeRoutes = require('./routes/recipes');
const revenueRoutes       = require('./routes/revenue');
const payrollSummaryRoutes= require('./routes/payrollSummary');
const rosterRoutes        = require('./routes/roster');
const maiseRoutes         = require('./routes/maise');
const announcementRoutes  = require('./routes/announcements');

// ── Public clock-in API (no auth) ─────────────────────────────────────────────
const PUBLIC_ATT = ['/active-staff','/current/','/holiday-check','/verify-pin','/clock-in','/clock-out','/outlets','/my-shifts','/availability'];
app.use('/api/attendance', (req, res, next) => {
  const isPublic = PUBLIC_ATT.some(p => req.path.startsWith(p));
  if (isPublic) return attendanceRoutes(req, res, next);
  requireAuthAPI(req, res, next);
}, attendanceRoutes);

// Public: apply
app.post('/api/apply', (req, res, next) => {
  req.url = '/submit';
  applicationRoutes(req, res, next);
});

// Public shift history
app.get('/api/attendance/my-shifts', attendanceRoutes);

// ── Manager API ───────────────────────────────────────────────────────────────
// Public staff name search (no auth — only returns name/id/role for leave tab)
app.get('/api/staff/public-search', (req, res) => {
  const db = require('./database');
  const q = req.query.q || '';
  if (q.length < 2) return res.json([]);
  try {
    const results = db.all(
      `SELECT id, name, role, staff_type FROM staff WHERE is_active=1 AND staff_type='fulltime' AND name LIKE ? LIMIT 8`,
      ['%' + q + '%']
    );
    res.json(results);
  } catch(e) { res.status(500).json({ error: e.message }); }
});
app.use('/api/staff',          requireAuthAPI, staffRoutes);
app.use('/api/applications',   requireAuthAPI, applicationRoutes);
app.use('/api/companies',       requireAuthAPI, companyRoutes);
app.use('/api/contracts',       requireAuthAPI, requireAdminAPI, contractRoutes);
app.use('/api/sign',           contractRoutes.signRouter); // public: a staff member signs their contract from the link they were sent
const hiringRoutes = require('./routes/hiring');
app.use('/api/careers',        hiringRoutes.pub);          // public: the careers page sends job applications here
app.use('/api/hiring',         requireAuthAPI, hiringRoutes.mgr);
app.use('/api/recipes', recipeRoutes); // public read, auth for write handled in route
app.use('/api/maise-kb',        requireAuthAPI, maiseKbRoutes);
app.use('/api/audit',           requireAuthAPI, requireAdmin, auditRoutes); // public
app.use('/api/leave',           leaveRoutes); // auth handled inside route
app.use('/api/facilities',      facilitiesRoutes); // auth handled inside route
app.use('/api/revenue',        requireAuthAPI, revenueRoutes);
app.use('/api/roster',         requireAuthAPI, rosterRoutes);
app.use('/api/maise',          requireAuthAPI, maiseRoutes);
app.use('/api/announcements',  announcementRoutes); // staff read is public, admin write checked inside

// ── Admin-only API ────────────────────────────────────────────────────────────
app.use('/api/payslip',        requireAuthAPI, requireAdminAPI, payslipRoutes);
app.use('/api/payroll-summary',requireAuthAPI, requireAdminAPI, payrollSummaryRoutes);

// ── Session info for frontend ─────────────────────────────────────────────────
app.get('/api/me', (req, res) => {
  const u = getUser(req);
  if (!u) return res.status(401).json({ error: 'Not logged in' });
  res.json({ id: u.id, username: u.username, name: u.name, role: u.role, outlets: u.outlets, outletNames: u.outletNames });
});

// ── HTML pages (public) ───────────────────────────────────────────────────────
app.get('/',          (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/clock',     (req, res) => res.sendFile(path.join(__dirname, 'public', 'clock.html')));
app.get('/join',      (req, res) => res.sendFile(path.join(__dirname, 'public', 'join.html')));
app.get(['/careers', '/apply'], (req, res) => res.sendFile(path.join(__dirname, 'public', 'careers.html'))); // job applications
app.get('/sign/:token', (req, res) => { res.set('Cache-Control', 'no-store'); res.set('X-Robots-Tag', 'noindex'); res.sendFile(path.join(__dirname, 'public', 'sign.html')); });
app.get('/my-shifts', (req, res) => res.sendFile(path.join(__dirname, 'public', 'my-shifts.html')));
app.get('/availability', (req, res) => res.sendFile(path.join(__dirname, 'public', 'availability.html'))); // staff submit weekly availability
app.get('/login',     (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));

// ── HTML pages (manager) ──────────────────────────────────────────────────────
app.get('/dashboard',       requireAuth,  (req, res) => res.sendFile(path.join(__dirname, 'public', 'dashboard.html')));
app.get('/m',               requireAuth,  (req, res) => res.sendFile(path.join(__dirname, 'public', 'm.html'))); // manager dashboard for phones
app.get('/staff',           requireAuth,  (req, res) => res.sendFile(path.join(__dirname, 'public', 'staff.html')));
app.get('/applications',    requireAuth,  (req, res) => res.sendFile(path.join(__dirname, 'public', 'applications.html')));
app.get('/hiring',          requireAuth,  (req, res) => res.sendFile(path.join(__dirname, 'public', 'hiring.html')));
app.get('/leave-admin',     requireAuth,  (req, res) => res.sendFile(path.join(__dirname, 'public', 'leave-admin.html')));
app.get('/leave-import',    requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'leave-import.html')));
app.get('/roster',          requireAuth,  (req, res) => res.sendFile(path.join(__dirname, 'public', 'roster.html')));
app.get('/labour-cost',     requireAuth,  (req, res) => res.sendFile(path.join(__dirname, 'public', 'labour-cost.html')));

// ── HTML pages (admin only) ───────────────────────────────────────────────────
app.get('/payslip',         requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'payslip.html')));
app.get('/payroll-summary', requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'payroll-summary.html')));
app.get('/users',           requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'users.html')));
app.get('/announcements',   requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'announcements.html')));
app.get('/recipes',            (req, res) => res.sendFile(path.join(__dirname, 'public', 'recipes.html')));
app.get('/maise',           (req, res) => res.sendFile(path.join(__dirname, 'public', 'maise-page.html')));
app.get('/maise-kb',        requireAuth, requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'maise-kb.html')));
app.get('/leave', (req, res) => res.sendFile(path.join(__dirname, 'public', 'leave.html')));
app.get('/report-fault', (req, res) => res.sendFile(path.join(__dirname, 'public', 'report-fault.html')));
app.get('/facilities',      requireAuth,  (req, res) => res.sendFile(path.join(__dirname, 'public', 'facilities.html')));
app.get('/companies',       requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'companies.html')));
app.get('/contracts',       requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'contracts.html')));


// Temporary admin password reset route
// Access: /reset-admin?token=RESET_TOKEN&password=newpassword
app.get('/reset-admin', async (req, res) => {
  const { token, password } = req.query;
  const validToken = process.env.RESET_TOKEN;
  if (!validToken || token !== validToken) {
    return res.status(403).send('Invalid token');
  }
  if (!password || password.length < 6) {
    return res.status(400).send('Password must be at least 6 characters');
  }
  try {
    const bcrypt = require('bcryptjs');
    const db = require('./database');
    const hashed = await bcrypt.hash(password, 10);
    db.run(`UPDATE users SET password=? WHERE username='admin'`, [hashed]);
    res.send('Admin password updated successfully. Remove RESET_TOKEN from Railway variables now.');
  } catch(e) {
    res.status(500).send('Error: ' + e.message);
  }
});


// ── Admin DB backup download ──────────────────────────────────────────────────
// Two ways in: an admin who is signed in (the Backup buttons), or deploy.sh with the backup key in the
// X-Backup-Key header. The key is BACKUP_TOKEN in Railway: 32 characters or more, or it's refused.
// It is never taken from the address, where it would end up in logs and browser history.
function backupKeyOK(req) {
  const crypto = require('crypto'), want = String(process.env.BACKUP_TOKEN || '').trim(), got = String(req.headers['x-backup-key'] || '').trim();
  if (want.length < 32 || !got) return false;
  const h = (s) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(want), h(got));
}
app.get('/api/backup', (req, res, next) => {
  if (backupKeyOK(req)) return next();
  if (req.headers['x-backup-key']) return res.status(403).send('Wrong backup key');
  requireAuthAPI(req, res, () => requireAdminAPI(req, res, next));
}, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const db = require('./database');
    const data = db.exportDB();
    if (!data) return res.status(500).send('Export failed');
    const date = new Date().toISOString().slice(0,10);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="mise-backup-${date}.db"`);
    res.send(Buffer.from(data));
  } catch(e) { res.status(500).send('Backup error: ' + e.message); }
});

// List auto-backups (admin only)
app.get('/api/backups/list', requireAuthAPI, requireAdminAPI, (req, res) => {
  const fs = require('fs'), path = require('path');
  const backupDir = '/app/data/backups';
  try {
    if (!fs.existsSync(backupDir)) return res.json([]);
    const files = fs.readdirSync(backupDir)
      .filter(f => f.endsWith('.db'))
      .sort().reverse()
      .map(f => ({ name: f, size: fs.statSync(path.join(backupDir, f)).size }));
    res.json(files);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Download specific auto-backup (admin only)
app.get('/api/backups/download/:filename', requireAuthAPI, requireAdminAPI, (req, res) => {
  const fs = require('fs'), path = require('path');
  const filename = req.params.filename.replace(/[^\w\-_.]/g, '');
  const filePath = path.join('/app/data/backups', filename);
  if (!fs.existsSync(filePath)) return res.status(404).send('Not found');
  res.download(filePath);
});



// ── Auto backup daily at 1:00 AM SGT (17:00 UTC) ─────────────────────────────
function scheduleAutoBackup() {
  const fs = require('fs');
  const path = require('path');

  function runBackup() {
    try {
      const db = require('./database');
      const data = db.exportDB(); // returns Uint8Array of the SQLite file
      if (!data) { console.log('[Auto backup] No data to backup'); return; }

      const backupDir = '/app/data/backups';
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });

      // Keep last 7 daily backups
      const date = new Date().toISOString().slice(0, 10);
      const backupPath = path.join(backupDir, `attendance-${date}.db`);
      fs.writeFileSync(backupPath, Buffer.from(data));

      // Keep up to 365 daily backups (1 year)
      const files = fs.readdirSync(backupDir)
        .filter(f => f.startsWith('attendance-') && f.endsWith('.db'))
        .sort();
      if (files.length > 365) {
        files.slice(0, files.length - 365).forEach(f => {
          try { fs.unlinkSync(path.join(backupDir, f)); } catch(e) {}
        });
      }

      console.log(`[Auto backup] Saved to ${backupPath} (${(data.length / 1024).toFixed(0)} KB)`);
    } catch(e) {
      console.error('[Auto backup] Error:', e.message);
    }
  }

  function scheduleNext() {
    const now = new Date();
    const next = new Date();
    next.setUTCHours(17, 0, 0, 0); // 1:00 AM SGT
    if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
    const delay = next - now;
    const hrs = Math.floor(delay / 3600000);
    const mins = Math.floor((delay % 3600000) / 60000);
    console.log(`[Auto backup] Next run in ${hrs}h ${mins}m (1:00 AM SGT)`);
    setTimeout(() => { runBackup(); scheduleNext(); }, delay);
  }

  scheduleNext();
}

// ── Auto clock-out at 11:59pm SGT daily ──────────────────────────────────────
// Closes any shift left open, setting clock-out to 23:59 SGT of the day it began.
// opts.onlyStale=true limits it to shifts that began before TODAY — safe to run
// at any time, since it never touches a shift someone is still on today.
function runAutoClockout(opts = {}) {
  const db = require('./database');
  const onlyStale = !!opts.onlyStale;
  try {
    let sql = `SELECT a.id, a.staff_id, a.clock_in FROM attendance a WHERE a.clock_out IS NULL`;
    if (onlyStale) sql += ` AND date(a.clock_in,'+8 hours') < date('now','+8 hours')`;
    const open = db.all(sql);
    if (!open.length) { console.log('[Auto clock-out] No open shifts'); return 0; }

    let count = 0;
    for (const record of open) {
      const clockIn = new Date(record.clock_in);
      // 23:59 SGT on the SGT date the shift began (15:59 UTC).
      const sgtDate = new Date(clockIn.getTime() + 8 * 3600000).toISOString().slice(0, 10);
      const clockOut = new Date(sgtDate + 'T15:59:00.000Z');
      if (clockOut <= clockIn) continue; // never close a shift before it started

      const grossMins = (clockOut - clockIn) / 60000;
      const breakMins = db.get(`SELECT COALESCE(SUM(duration_mins),0) AS total FROM breaks WHERE attendance_id=?`, [record.id])?.total || 0;
      const totalHours = Math.round(Math.max(0, grossMins - breakMins) / 60 * 100) / 100;

      const staff = db.get(`SELECT * FROM staff WHERE id=?`, [record.staff_id]);
      const isPH = db.get(`SELECT 1 AS x FROM public_holidays WHERE date=?`, [sgtDate]) ? 1 : 0;
      // computeShiftCost returns an object — take its .cost (the previous code
      // multiplied the whole object and passed the wrong args, producing NaN).
      const { cost } = staff ? db.computeShiftCost(staff, totalHours, isPH) : { cost: 0 };

      db.run(
        `UPDATE attendance SET clock_out=?, break_minutes=?, total_hours=?, total_cost=?, notes=? WHERE id=?`,
        [clockOut.toISOString(), breakMins, totalHours, cost, 'Auto clocked out at 23:59', record.id]
      );
      db.run(`UPDATE breaks SET break_end=?, duration_mins=0 WHERE attendance_id=? AND break_end IS NULL`, [clockOut.toISOString(), record.id]);
      count++;
    }
    if (count) db.saveDB();
    console.log(`[Auto clock-out] Closed ${count} shift(s) at 23:59 SGT`);
    return count;
  } catch(e) {
    console.error('[Auto clock-out] Error:', e.message);
    return 0;
  }
}

function scheduleAutoClockout() {
  function scheduleNext() {
    const now = new Date();
    const next = new Date();
    next.setUTCHours(15, 59, 0, 0);
    if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
    const delay = next - now;
    const hrs = Math.floor(delay/3600000), mins = Math.floor((delay%3600000)/60000);
    console.log(`[Auto clock-out] Scheduled — next run in ${hrs}h ${mins}m (23:59 SGT)`);
    setTimeout(() => { runAutoClockout(); scheduleNext(); }, delay);
  }
  scheduleNext();
}


// Manual auto clock-out trigger (admin only). onlyStale so it can be run any time
// of day without closing shifts people are currently on.
app.post('/api/admin/auto-clockout', requireAuthAPI, (req, res) => {
  if (req.session?.user?.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  try {
    const count = runAutoClockout({ onlyStale: true });
    res.json({ success: true, count, message: `${count} stale shift(s) closed` });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// One-time backlog cleanup (admin only): delete open shifts that began before
// YESTERDAY. These are incomplete error records (someone clocked in and never
// out, days/weeks ago). Deleting them — rather than auto-closing — avoids
// manufacturing phantom multi-hour shifts and cost in already-settled months.
// Yesterday's open shifts are left alone (tonight's auto clock-out closes those).
app.post('/api/admin/clear-stale-shifts', requireAuthAPI, (req, res) => {
  if (req.session?.user?.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  try {
    const db = require('./database');
    const stale = db.all(
      `SELECT a.id, a.clock_in, s.name AS staff, o.name AS outlet
       FROM attendance a JOIN staff s ON a.staff_id=s.id
       LEFT JOIN outlets o ON a.outlet_id=o.id
       WHERE a.clock_out IS NULL AND date(a.clock_in,'+8 hours') < date('now','+8 hours','-1 day')
       ORDER BY a.clock_in`);
    for (const r of stale) {
      db.run('DELETE FROM breaks WHERE attendance_id=?', [r.id]);
      db.run('DELETE FROM attendance WHERE id=?', [r.id]);
    }
    if (stale.length) db.saveDB();
    res.json({
      success: true, deleted: stale.length,
      shifts: stale.map(r => `${r.staff}${r.outlet ? ` (${r.outlet})` : ''} — ${r.clock_in}`),
    });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ── Daily flag report via WhatsApp at 9:00 AM SGT (01:00 UTC) ─────────────────
// A scheduled (business-initiated) WhatsApp message must use an approved template,
// so this sends an approved Utility template (ContentSid) with the day's counts as
// variables — {{1}} date, {{2}} missed clock-outs, {{3}} geo-flagged — and a link
// to the dashboard for the full list. Recipient: DAILY_REPORT_WHATSAPP_TO, falling
// back to the fault-alert recipient (TWILIO_WHATSAPP_TO).
const DAILY_REPORT_CONTENT_SID = process.env.DAILY_REPORT_CONTENT_SID || 'HX29edac4c373dc6ddf57ef95591b94acf';

function fmtSGT(iso) {
  try {
    return new Date(iso).toLocaleString('en-SG', {
      timeZone: 'Asia/Singapore', weekday: 'short', day: '2-digit', month: 'short',
      hour: '2-digit', minute: '2-digit', hour12: true,
    });
  } catch { return iso; }
}

// Pull the day's flags. Returns the SGT date label plus the missed/geo rows.
function computeDailyFlags() {
  const db = require('./database');
  const todaySG = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const dateStr = new Date().toLocaleDateString('en-SG', { timeZone: 'Asia/Singapore', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });

  // Missed clock-outs — yesterday's shifts the person didn't close themselves:
  // either still open, or auto-closed at 23:59. (Scoped to yesterday so the list
  // reflects the latest misses rather than piling up, now that nightly auto
  // clock-out keeps older shifts from lingering.)
  const missed = db.all(
    `SELECT a.clock_in, s.name AS staff, o.name AS outlet
     FROM attendance a JOIN staff s ON a.staff_id=s.id
     LEFT JOIN outlets o ON a.outlet_id=o.id
     WHERE date(a.clock_in,'+8 hours') = date(?, '-1 day')
       AND ( a.clock_out IS NULL OR a.notes = 'Auto clocked out at 23:59' )
     ORDER BY a.clock_in`, [todaySG]);

  // Geo-flagged clock-ins — yesterday (SGT)
  const geo = db.all(
    `SELECT a.clock_in, a.geo_distance_m, s.name AS staff, o.name AS outlet
     FROM attendance a JOIN staff s ON a.staff_id=s.id
     LEFT JOIN outlets o ON a.outlet_id=o.id
     WHERE a.geo_flagged=1 AND date(a.clock_in,'+8 hours') = date(?, '-1 day')
     ORDER BY a.clock_in`, [todaySG]);

  return { dateStr, missed, geo };
}

// A plain-text detail list of the flags (shown in the manual test response; the
// WhatsApp itself only carries the counts + dashboard link via the template).
function flagsDetail({ dateStr, missed, geo }) {
  const lines = [`Mise daily report — ${dateStr}`, ''];
  lines.push(`Missed clock-outs (${missed.length})`);
  missed.forEach(r => lines.push(`- ${r.staff}: in ${fmtSGT(r.clock_in)}${r.outlet ? ` (${r.outlet})` : ''}`));
  lines.push('');
  lines.push(`Geo-flagged clock-ins yesterday (${geo.length})`);
  geo.forEach(r => {
    const dist = (r.geo_distance_m == null) ? 'location not shared' : `${r.geo_distance_m}m from outlet`;
    lines.push(`- ${r.staff}: ${fmtSGT(r.clock_in)}${r.outlet ? ` (${r.outlet})` : ''}, ${dist}`);
  });
  return lines.join('\n').trim();
}

// Send the approved WhatsApp template with the day's counts as ContentVariables.
async function sendDailyReportWhatsApp(vars) {
  const sid   = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from  = process.env.TWILIO_WHATSAPP_FROM;
  const to    = process.env.DAILY_REPORT_WHATSAPP_TO || process.env.TWILIO_WHATSAPP_TO;
  const missing = [];
  if (!sid)   missing.push('TWILIO_ACCOUNT_SID');
  if (!token) missing.push('TWILIO_AUTH_TOKEN');
  if (!from)  missing.push('TWILIO_WHATSAPP_FROM');
  if (!to)    missing.push('DAILY_REPORT_WHATSAPP_TO (or TWILIO_WHATSAPP_TO)');
  if (!DAILY_REPORT_CONTENT_SID) missing.push('DAILY_REPORT_CONTENT_SID');
  if (missing.length) {
    console.log('[Daily report] Not configured — missing:', missing.join(', '));
    return { configured: false, missing, from: from || null, results: [] };
  }
  const auth = 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64');
  const url  = `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`;
  const results = [];
  for (const raw of to.split(',').map(s => s.trim()).filter(Boolean)) {
    const dest = raw.startsWith('whatsapp:') ? raw : 'whatsapp:' + raw;
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Authorization': auth, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          From: from, To: dest,
          ContentSid: DAILY_REPORT_CONTENT_SID,
          ContentVariables: JSON.stringify(vars),
        }).toString(),
      });
      let data = {}; try { data = await resp.json(); } catch (e) {}
      results.push({ to: dest, http: resp.status, ok: resp.ok, sid: data.sid || null,
                     twilioStatus: data.status || null, code: data.code || null, message: data.message || null });
      if (!resp.ok) console.error('[Daily report] Twilio error for', dest, '→', data.code, data.message);
    } catch (e) {
      results.push({ to: dest, ok: false, error: e.message });
      console.error('[Daily report] send failed:', e.message);
    }
  }
  return { configured: true, from, contentSid: DAILY_REPORT_CONTENT_SID, results };
}

function reportVariables(flags) {
  // {{2}} carries the names + outlets of missed clock-outs (comma-separated —
  // WhatsApp template variables can't contain line breaks). {{3}} is the
  // geo-flagged count. Capped so one bad day can't make an over-long variable.
  const CAP = 15;
  let missedStr;
  if (!flags.missed.length) {
    missedStr = 'None';
  } else {
    const names = flags.missed.slice(0, CAP).map(r => `${r.staff}${r.outlet ? ` (${r.outlet})` : ''}`);
    missedStr = names.join(', ');
    if (flags.missed.length > CAP) missedStr += `, +${flags.missed.length - CAP} more`;
  }
  return { '1': flags.dateStr, '2': missedStr, '3': String(flags.geo.length) };
}

async function runDailyReport() {
  try {
    const flags = computeDailyFlags();
    await sendDailyReportWhatsApp(reportVariables(flags));
    console.log('[Daily report] Sent.');
  } catch (e) { console.error('[Daily report] Error:', e.message); }
}

function scheduleDailyReport() {
  function scheduleNext() {
    const now = new Date();
    const next = new Date();
    next.setUTCHours(1, 0, 0, 0); // 9:00 AM SGT
    if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
    const delay = next - now;
    const hrs = Math.floor(delay / 3600000), mins = Math.floor((delay % 3600000) / 60000);
    console.log(`[Daily report] Scheduled — next run in ${hrs}h ${mins}m (9:00 AM SGT)`);
    setTimeout(() => { runDailyReport(); scheduleNext(); }, delay);
  }
  scheduleNext();
}

// Manual daily-report trigger (admin only, for testing) — also returns a preview
app.post('/api/admin/daily-report', requireAuthAPI, async (req, res) => {
  if (req.session?.user?.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  try {
    const flags = computeDailyFlags();
    const vars = reportVariables(flags);
    const delivery = await sendDailyReportWhatsApp(vars);
    res.json({ success: true, variables: vars, detail: flagsDetail(flags), delivery });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


initDB().then(() => syncAdminPassword()).then(() => {
  app.listen(PORT, () => {
    const base = process.env.BASE_URL || `http://localhost:${PORT}`;
    console.log(`\n🍽  Mise — Restaurant Management`);
    console.log(`   Clock-in:  ${base}/`);
    console.log(`   Dashboard: ${base}/dashboard`);
    console.log(`   Login:     ${base}/login`);
    console.log(`   Admin:     admin / ${process.env.ADMIN_PASSWORD || 'admin1234'}\n`);
  });
  scheduleDailyReport();   // 9:00 AM SGT WhatsApp flag report
  scheduleAutoClockout();  // 23:59 SGT nightly auto clock-out
}).catch(err => { console.error('DB init failed:', err); process.exit(1); });
