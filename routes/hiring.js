'use strict';
// Job applications: the public careers page (/careers) sends them here; managers review them in
// Applications › Job applications. CVs are saved as files next to the database, in punch-files/cv.
const express = require('express');
const multer  = require('multer');
const crypto  = require('crypto');
const fs      = require('fs');
const path    = require('path');
const db      = require('../database');
const { writeLog } = require('./audit');

const pub = express.Router();   // /api/careers (no sign-in)
const mgr = express.Router();   // /api/hiring  (managers)

const DIR = path.join(path.dirname(path.resolve(process.env.DB_PATH || './attendance.db')), 'punch-files', 'cv');
const TYPES = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/heic': '.heic',
  'application/msword': '.doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx' };
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
const STATUSES = ['new', 'shortlisted', 'interview', 'hired', 'not_hired'];
const POSITIONS = ['Service crew (front of house)', 'Kitchen crew (back of house)', 'Barista', 'Bartender', 'Cook / Chef', 'Supervisor / Manager', 'Other'];
const WORK = ['Singapore Citizen', 'Singapore PR', 'Student pass', 'Other pass (e.g. LTVP, dependant pass)', 'I need a work pass'];
const now = () => new Date().toISOString();
const t = (v, n) => String(v == null ? '' : v).trim().slice(0, n);

// light flood guard: 5 applications per IP per hour
const hits = new Map();
function guard(req) { const k = req.ip, n = Date.now(), a = (hits.get(k) || []).filter((x) => n - x < 3600e3); if (a.length >= 5) { const e = new Error('Too many applications from here. Try again later.'); e.status = 429; throw e; } a.push(n); hits.set(k, a); }

pub.get('/info', (req, res) => {
  try { res.json({ positions: POSITIONS, work: WORK, outlets: db.all('SELECT id, name FROM outlets WHERE is_active=1 ORDER BY name').map((o) => o.name) }); }
  catch (e) { res.status(500).json({ error: 'Something went wrong.' }); }
});
pub.post('/', (req, res) => {
  upload.single('cv')(req, res, (err) => {
    try {
      if (err) { const e = new Error(err.code === 'LIMIT_FILE_SIZE' ? 'Your CV is over 5 MB. Send a smaller file, or leave it out.' : 'That file couldn’t be uploaded.'); e.status = 400; throw e; }
      const b = req.body || {};
      if (b.website) return res.json({ success: true }); // a form robot filled the hidden box
      guard(req);
      const name = t(b.name, 100).toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
      const mobile = t(b.mobile, 20).replace(/[^\d+ ]/g, '');
      const email = t(b.email, 120).toLowerCase();
      if (name.length < 2) throw Object.assign(new Error('Add your full name.'), { status: 400 });
      if (mobile.replace(/\D/g, '').length < 8) throw Object.assign(new Error('Add a mobile number we can reach you on.'), { status: 400 });
      if (email && !/^\S+@\S+\.\S+$/.test(email)) throw Object.assign(new Error('Check your email address.'), { status: 400 });
      if (!t(b.position, 80)) throw Object.assign(new Error('Pick the job you’re applying for.'), { status: 400 });
      if (!b.consent) throw Object.assign(new Error('Tick the box to let us use your details for your application.'), { status: 400 });
      let cv = null;
      if (req.file) {
        const ext = TYPES[req.file.mimetype];
        if (!ext) throw Object.assign(new Error('Send your CV as a PDF, Word file or photo.'), { status: 400 });
        fs.mkdirSync(DIR, { recursive: true });
        const file = Date.now() + '-' + crypto.randomBytes(6).toString('hex') + ext;
        fs.writeFileSync(path.join(DIR, file), req.file.buffer);
        cv = { file, name: t(req.file.originalname, 120) || 'CV' + ext, mime: req.file.mimetype, size: req.file.size };
      }
      const outlets = [].concat(b.outlets || []).map((o) => t(o, 80)).filter(Boolean).slice(0, 12);
      db.run(`INSERT INTO job_applications (name, mobile, email, position, emp_type, outlets, start_date, availability, work_status, experience, cv_file, cv_name, cv_mime, cv_size, status, created_at, ip)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'new', ?, ?)`,
        [name, mobile, email || null, t(b.position, 80) + (b.position === 'Other' && b.position_other ? ': ' + t(b.position_other, 80) : ''), t(b.emp_type, 20), JSON.stringify(outlets),
          /^\d{4}-\d{2}-\d{2}$/.test(b.start_date || '') ? b.start_date : null, t(b.availability, 400), t(b.work_status, 80), t(b.experience, 2000),
          cv && cv.file, cv && cv.name, cv && cv.mime, cv && cv.size, now(), String(req.get('x-forwarded-for') || req.ip || '').split(',')[0].trim().slice(0, 60)]);
      res.json({ success: true });
    } catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong. Please try again.' }); }
  });
});

const view = (r) => ({ ...r, outlets: (() => { try { return JSON.parse(r.outlets || '[]'); } catch (e) { return []; } })(), cv_file: undefined, hasCv: !!r.cv_file, ip: undefined });
mgr.get('/', (req, res) => {
  const st = STATUSES.includes(req.query.status) ? req.query.status : null;
  const rows = st ? db.all('SELECT * FROM job_applications WHERE status=? ORDER BY id DESC LIMIT 500', [st]) : db.all('SELECT * FROM job_applications ORDER BY id DESC LIMIT 500');
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])); for (const r of db.all('SELECT status, COUNT(*) AS n FROM job_applications GROUP BY status')) counts[r.status] = r.n;
  res.json({ applications: rows.map(view), counts, statuses: STATUSES, isAdmin: req.session?.user?.role === 'admin' });
});
mgr.get('/:id/cv', (req, res) => {
  const r = db.get('SELECT cv_file, cv_name, cv_mime FROM job_applications WHERE id=?', [req.params.id]);
  if (!r || !r.cv_file) return res.status(404).send('No CV');
  const f = path.join(DIR, path.basename(r.cv_file));
  if (!fs.existsSync(f)) return res.status(404).send('The CV file is missing.');
  res.setHeader('Content-Type', r.cv_mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', (req.query.download === '1' ? 'attachment' : 'inline') + '; filename="' + String(r.cv_name || 'CV').replace(/[^\w .()-]/g, '') + '"');
  fs.createReadStream(f).pipe(res);
});
mgr.post('/:id', (req, res) => {
  const r = db.get('SELECT * FROM job_applications WHERE id=?', [req.params.id]); if (!r) return res.status(404).json({ error: 'Not found' });
  const u = req.session?.user?.name || req.session?.user?.username || 'Manager';
  const status = req.body.status !== undefined ? (STATUSES.includes(req.body.status) ? req.body.status : null) : r.status;
  if (!status) return res.status(400).json({ error: 'Unknown status' });
  const notes = req.body.notes !== undefined ? t(req.body.notes, 4000) : r.notes;
  db.run('UPDATE job_applications SET status=?, notes=?, updated_at=?, updated_by=? WHERE id=?', [status, notes, now(), u, r.id]);
  if (status !== r.status) writeLog(u, 'job_application_' + status, 'job_application', r.id, r.name, { position: r.position });
  res.json({ success: true });
});
// Admin: delete an application and its CV (e.g. when someone asks for their details to be removed)
mgr.delete('/:id', (req, res) => {
  if (req.session?.user?.role !== 'admin') return res.status(403).json({ error: 'Only an admin can delete applications.' });
  const r = db.get('SELECT * FROM job_applications WHERE id=?', [req.params.id]); if (!r) return res.status(404).json({ error: 'Not found' });
  if (r.cv_file) { try { fs.unlinkSync(path.join(DIR, path.basename(r.cv_file))); } catch (e) {} }
  db.run('DELETE FROM job_applications WHERE id=?', [r.id]);
  writeLog(req.session.user.name || 'Admin', 'job_application_deleted', 'job_application', r.id, r.name, {});
  res.json({ success: true });
});

module.exports = { pub, mgr };
