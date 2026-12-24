'use strict';
const express = require('express');
const router  = express.Router();
const db      = require('../database');

// Check if the requesting user can access this outlet
function canAccessOutlet(req, outletId) {
  const user = req.session?.user;
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (!outletId) return true; // no outlet filter = allowed for managers (they'll filter via UI)
  return user.outlets?.includes(parseInt(outletId));
}

// ── Settings: closed days + shift times per outlet/month ──────────────────────
router.get('/settings', (req, res) => {
  const { year, month, outletId } = req.query;
  if (!year || !month) return res.status(400).json({ error: 'year and month required' });
  try {
    let row = db.get(
      `SELECT * FROM roster_settings WHERE outlet_id=? AND year=? AND month=?`,
      [outletId || null, parseInt(year), parseInt(month)]
    );
    if (!row) {
      // Return defaults
      row = {
        outlet_id: outletId || null, year: parseInt(year), month: parseInt(month),
        closed_days: '[]', overridden_days: '[]',
        shift_times: JSON.stringify({
          opening:   { start: '10:00', end: '17:00' },
          closing:   { start: '17:00', end: '23:00' },
          fullshift: { start: '10:00', end: '23:00' },
        })
      };
    }
    row.closed_days     = JSON.parse(row.closed_days     || '[]');
    row.overridden_days = JSON.parse(row.overridden_days || '[]');
    row.shift_times     = JSON.parse(row.shift_times     || '{}');
    res.json(row);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.put('/settings', (req, res) => {
  const { year, month, outletId, closed_days, shift_times, overridden_days } = req.body;
  if (!year || !month) return res.status(400).json({ error: 'year and month required' });
  try {
    db.run(
      `INSERT INTO roster_settings (outlet_id, year, month, closed_days, shift_times, overridden_days)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(outlet_id,year,month) DO UPDATE SET closed_days=excluded.closed_days, shift_times=excluded.shift_times, overridden_days=excluded.overridden_days`,
      [outletId || null, year, month,
       JSON.stringify(closed_days || []),
       JSON.stringify(shift_times || {}),
       JSON.stringify(overridden_days || [])]
    );
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Availability ──────────────────────────────────────────────────────────────
router.get('/availability', (req, res) => {
  const { year, month, outletId, staffId } = req.query;
  if (!year || !month) return res.status(400).json({ error: 'year and month required' });
  try {
    let sql = `SELECT ra.*, s.name as staff_name, s.role
               FROM roster_availability ra
               JOIN staff s ON ra.staff_id=s.id
               WHERE ra.year=? AND ra.month=? AND ra.available=1`;
    const params = [parseInt(year), parseInt(month)];
    if (outletId) { sql += ` AND ra.outlet_id=?`; params.push(outletId); }
    if (staffId)  { sql += ` AND ra.staff_id=?`;  params.push(staffId); }
    res.json(db.all(sql, params));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

const _toMin = t => { const m=/^(\d{1,2}):(\d{2})$/.exec(String(t||'')); return m ? (+m[1])*60+(+m[2]) : null; };
router.post('/availability', (req, res) => {
  const { staffId, outletId, year, month, day, available, start, end } = req.body;
  if (!staffId || !year || !month || !day)
    return res.status(400).json({ error: 'staffId, year, month, day required' });
  try {
    const avail = available ? 1 : 0;
    const sm = avail ? _toMin(start) : null, em = avail ? _toMin(end) : null;
    db.run(
      `INSERT INTO roster_availability (staff_id, outlet_id, year, month, day, available, start_min, end_min)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(staff_id,outlet_id,year,month,day) DO UPDATE SET available=excluded.available, start_min=excluded.start_min, end_min=excluded.end_min`,
      [staffId, outletId || null, year, month, day, avail, sm, em]
    );
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Bulk set availability for a staff member
router.post('/availability/bulk', (req, res) => {
  const { staffId, outletId, year, month, entries } = req.body;
  if (!staffId || !year || !month || !entries) return res.status(400).json({ error: 'Missing fields' });
  try {
    for (const e of entries) {
      const avail = e.available ? 1 : 0;
      const sm = avail ? _toMin(e.start) : null, em = avail ? _toMin(e.end) : null;
      db.run(
        `INSERT INTO roster_availability (staff_id, outlet_id, year, month, day, available, start_min, end_min)
         VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(staff_id,outlet_id,year,month,day) DO UPDATE SET available=excluded.available, start_min=excluded.start_min, end_min=excluded.end_min`,
        [staffId, outletId || null, year, month, e.day, avail, sm, em]
      );
    }
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Clear all availability for a staff/month
router.delete('/availability', (req, res) => {
  const { staffId, outletId, year, month } = req.query;
  if (!staffId || !year || !month) return res.status(400).json({ error: 'Missing fields' });
  try {
    db.run(
      `DELETE FROM roster_availability WHERE staff_id=? AND year=? AND month=?`,
      [staffId, year, month]
    );
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Schedule ──────────────────────────────────────────────────────────────────
router.get('/schedule', (req, res) => {
  const { year, month, outletId } = req.query;
  if (!year || !month) return res.status(400).json({ error: 'year and month required' });
  if (outletId && !canAccessOutlet(req, outletId)) return res.status(403).json({ error: 'Access denied' });
  try {
    let sql = `SELECT rs.id, rs.staff_id, rs.outlet_id, rs.year, rs.month, rs.day, rs.role_group, rs.shift_label, rs.start_time, rs.end_time, rs.removed, s.name as staff_name, s.role, s.hourly_rate, s.monthly_salary, s.staff_type
               FROM roster_schedule rs
               JOIN staff s ON rs.staff_id=s.id
               WHERE rs.year=? AND rs.month=?`;
    const params = [parseInt(year), parseInt(month)];
    if (outletId) { sql += ` AND rs.outlet_id=?`; params.push(outletId); }
    res.json(db.all(sql, params));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/schedule', (req, res) => {
  const { staffId, outletId, year, month, day, role_group, shift_label, start_time, end_time } = req.body;
  if (!staffId || !year || !month || !day) return res.status(400).json({ error: 'Missing fields' });
  try {
    db.run(
      `INSERT INTO roster_schedule (staff_id, outlet_id, year, month, day, role_group, shift_label, start_time, end_time, removed)
       VALUES (?,?,?,?,?,?,?,?,?,0)
       ON CONFLICT(staff_id,outlet_id,year,month,day) DO UPDATE SET role_group=excluded.role_group, shift_label=excluded.shift_label, start_time=excluded.start_time, end_time=excluded.end_time, removed=0`,
      [staffId, outletId || null, year, month, day, role_group || 'foh', shift_label || null, start_time || null, end_time || null]
    );
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.put('/schedule/:id', (req, res) => {
  const { shift_label, role_group, removed } = req.body;
  try {
    const updates = [];
    const params = [];
    if (shift_label !== undefined) { updates.push('shift_label=?'); params.push(shift_label); }
    if (role_group  !== undefined) { updates.push('role_group=?');  params.push(role_group); }
    if (removed     !== undefined) { updates.push('removed=?');     params.push(removed ? 1 : 0); }
    const { start_time, end_time } = req.body;
    if (start_time  !== undefined) { updates.push('start_time=?');  params.push(start_time); }
    if (end_time    !== undefined) { updates.push('end_time=?');    params.push(end_time); }
    if (!updates.length) return res.status(400).json({ error: 'Nothing to update' });
    params.push(req.params.id);
    db.run(`UPDATE roster_schedule SET ${updates.join(',')} WHERE id=?`, params);
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.delete('/schedule/:id', (req, res) => {
  try {
    db.run(`DELETE FROM roster_schedule WHERE id=?`, [req.params.id]);
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── COL: Cost of Labour ───────────────────────────────────────────────────────
router.get('/col', (req, res) => {
  const { year, month, outletId, week } = req.query;
  if (!year || !month) return res.status(400).json({ error: 'year and month required' });
  try {
    let sql = `SELECT rs.*, s.name as staff_name, s.hourly_rate, s.monthly_salary, s.staff_type
               FROM roster_schedule rs
               JOIN staff s ON rs.staff_id=s.id
               WHERE rs.year=? AND rs.month=? AND rs.removed=0 AND rs.shift_label IS NOT NULL AND rs.shift_label != ''`;
    const params = [parseInt(year), parseInt(month)];
    if (outletId) { sql += ` AND rs.outlet_id=?`; params.push(outletId); }
    if (week) {
      // week = 1..5, filter by day range
      const w = parseInt(week);
      const startDay = (w - 1) * 7 + 1;
      const endDay   = w * 7;
      sql += ` AND rs.day>=? AND rs.day<=?`;
      params.push(startDay, endDay);
    }
    sql += ` ORDER BY s.name, rs.day`;

    const rows = db.all(sql, params);

    // Get shift times for hour calculation
    const settings = db.get(
      `SELECT shift_times FROM roster_settings WHERE outlet_id=? AND year=? AND month=?`,
      [outletId || null, parseInt(year), parseInt(month)]
    );
    const shiftTimes = settings ? JSON.parse(settings.shift_times) : {
      opening:   { start: '10:00', end: '17:00' },
      closing:   { start: '17:00', end: '23:00' },
      fullshift: { start: '10:00', end: '23:00' },
    };

    // Parse hours from start_time/end_time (HH:MM) or shift label
    function parseHours(label, shiftTimesObj, startTime, endTime) {
      // Prefer explicit start/end times
      if (startTime && endTime) {
        const [sh,sm] = startTime.split(':').map(Number);
        const [eh,em] = endTime.split(':').map(Number);
        const diff = (eh*60+em) - (sh*60+sm);
        return diff > 0 ? Math.round(diff / 60 * 100) / 100 : 0;
      }
      if (!label) return 0;
      label = label.trim();
      const parts = label.split('-');
      if (parts.length < 2) return 0;

      function toMins(t) {
        t = t.trim().toUpperCase();
        if (t === 'C' || t === 'CLOSE') {
          const [ch, cm] = (shiftTimesObj.closing?.end || '23:00').split(':').map(Number);
          return ch * 60 + (cm || 0);
        }
        const clean = t.replace('.', ':');
        if (clean.includes(':')) {
          const [h, m] = clean.split(':').map(Number);
          return h * 60 + (m || 0);
        }
        return parseFloat(t) * 60;
      }

      const startMins = toMins(parts[0]);
      const endMins   = toMins(parts.slice(1).join('-'));
      const diff = endMins - startMins;
      return diff > 0 ? Math.round(diff / 60 * 100) / 100 : 0;
    }

    // Group by staff
    const byStaff = {};
    for (const r of rows) {
      const hours = parseHours(r.shift_label, shiftTimes, r.start_time, r.end_time);
      const rate  = r.staff_type === 'parttime' ? (r.hourly_rate || 0) : (r.monthly_salary || 0) / 26 / 8;
      const cost  = Math.round(hours * rate * 100) / 100;

      if (!byStaff[r.staff_id]) {
        byStaff[r.staff_id] = {
          staff_id: r.staff_id, name: r.staff_name,
          hourly_rate: Math.round(rate * 100) / 100,
          totalHours: 0, totalCost: 0, shifts: []
        };
      }
      byStaff[r.staff_id].totalHours += hours;
      byStaff[r.staff_id].totalCost  += cost;
      byStaff[r.staff_id].shifts.push({
        day: r.day, shift_label: r.shift_label,
        start_time: r.start_time, end_time: r.end_time,
        section: r.role_group,
        hours, rate: Math.round(rate * 100) / 100, cost
      });
    }

    const staffList = Object.values(byStaff).map(s => ({
      ...s,
      totalHours: Math.round(s.totalHours * 100) / 100,
      totalCost:  Math.round(s.totalCost  * 100) / 100,
    }));

    const totals = staffList.reduce((a, s) => ({
      totalHours: a.totalHours + s.totalHours,
      totalCost:  a.totalCost  + s.totalCost,
    }), { totalHours: 0, totalCost: 0 });

    res.json({ staff: staffList, totals, shiftTimes });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Uploaded schedules (for outlets that don't build the roster in Punch) ─────
const multer = require('multer');
const fsx    = require('fs');
const pathx  = require('path');
const SCHED_DIR = pathx.join(pathx.dirname(pathx.resolve(process.env.DB_PATH || './attendance.db')), 'punch-files', 'schedules');
const schedUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 8 } });
const SCHED_EXT = { 'application/pdf':'.pdf','image/jpeg':'.jpg','image/jpg':'.jpg','image/png':'.png','image/webp':'.webp','image/heic':'.heic' };
const isAdminReq = (req) => req.session?.user?.role === 'admin';

// Average hourly rate by role (FOH/BOH), at a date, for staff who work this outlet.
// Part-timers use their hourly rate; full-timers their hourly-equivalent (salary/26/8).
// Uses the rate in effect on the period's start; falls back to the group average.
function outletRoleRates(outletId, dateStr) {
  const rate = (s) => {
    const r = db.effectiveRate ? db.effectiveRate(s, dateStr) : s;
    return (r.staff_type === 'parttime') ? (r.hourly_rate || 0) : ((r.monthly_salary || 0) / 26 / 8);
  };
  let staff = [];
  if (outletId) {
    staff = db.all(
      `SELECT DISTINCT s.* FROM staff s JOIN attendance a ON a.staff_id = s.id
        WHERE s.is_active = 1 AND a.outlet_id = ? AND date(a.clock_in,'+8 hours') >= date('now','-120 days')`,
      [outletId]
    );
  }
  if (!staff.length) staff = db.all(`SELECT * FROM staff WHERE is_active = 1`);
  const acc = { FOH: [0, 0], BOH: [0, 0] };
  for (const s of staff) {
    const role = s.role === 'BOH' ? 'BOH' : 'FOH';
    const r = rate(s);
    if (r > 0) { acc[role][0] += r; acc[role][1] += 1; }
  }
  const avg = (x) => (x[1] ? x[0] / x[1] : 0);
  let foh = avg(acc.FOH), boh = avg(acc.BOH);
  if (!foh) foh = boh; if (!boh) boh = foh;
  return { foh: Math.round(foh * 100) / 100, boh: Math.round(boh * 100) / 100 };
}

// Sales for the period: MISE Order first (if configured), else Punch's own revenue entries.
async function periodSales(outletId, from, to) {
  const base = (process.env.ORDER_URL || '').replace(/\/$/, '');
  const key  = process.env.ORDER_KEY || '';
  let orderId = outletId;
  try { const m = JSON.parse(process.env.ORDER_OUTLET_MAP || '{}'); if (m[outletId] != null) orderId = m[outletId]; } catch (e) {}
  if (base && key && typeof fetch === 'function') {
    try {
      const opts = { headers: { Authorization: 'Bearer ' + key } };
      try { opts.signal = AbortSignal.timeout(6000); } catch (e) {}
      const r = await fetch(`${base}/api/sales?outlet_id=${encodeURIComponent(orderId)}&from=${from}&to=${to}`, opts);
      if (r.ok) { const d = await r.json(); const n = Number(d.net_sales); if (isFinite(n) && n >= 0) return { sales: n, source: 'order' }; }
    } catch (e) { /* fall through to manual */ }
  }
  const row = db.get(
    `SELECT COALESCE(SUM(revenue),0) AS s FROM revenue_entries WHERE week_start >= ? AND week_start <= ? ${outletId ? 'AND outlet_id = ?' : ''}`,
    outletId ? [from, to, outletId] : [from, to]
  );
  const s = row?.s || 0;
  return { sales: s, source: s > 0 ? 'manual' : ((base && key) ? 'order-empty' : 'none') };
}

function schedRange(u) {
  const d = u.period_start;
  if (u.period_type === 'month') {
    const [y, m] = d.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0));
    return { from: `${d.slice(0, 7)}-01`, to: last.toISOString().slice(0, 10) };
  }
  const start = new Date(d + 'T00:00:00Z');
  const end = new Date(start.getTime() + 6 * 86400000);
  return { from: d, to: end.toISOString().slice(0, 10) };
}

async function decorateUpload(u) {
  const files = db.all(`SELECT id, name, mime, size FROM schedule_upload_files WHERE upload_id = ?`, [u.id]);
  const rates = outletRoleRates(u.outlet_id, u.period_start);
  const est   = Math.round((u.foh_hours * rates.foh + u.boh_hours * rates.boh) * 100) / 100;
  const { from, to } = schedRange(u);
  const { sales, source } = await periodSales(u.outlet_id, from, to);
  const pct = sales > 0 ? Math.round((est / sales) * 1000) / 10 : null;
  return { ...u, files, hours: Math.round((u.foh_hours + u.boh_hours) * 100) / 100,
    est_cost: est, rates, sales, sales_source: source, labour_pct: pct, from, to };
}

// Blended FOH/BOH rates for an outlet (for the upload form's live estimate)
router.get('/rates', (req, res) => {
  try {
    const outletId = req.query.outlet_id || req.query.outletId;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : new Date(Date.now() + 8*3600000).toISOString().slice(0,10);
    res.json(outletRoleRates(outletId, date));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/uploads', async (req, res) => {
  try {
    const outletId = req.query.outlet_id || req.query.outletId;
    if (outletId && !canAccessOutlet(req, outletId)) return res.status(403).json({ error: 'No access to this outlet' });
    let sql = `SELECT * FROM schedule_uploads`; const p = [];
    if (outletId) { sql += ` WHERE outlet_id = ?`; p.push(outletId); }
    sql += ` ORDER BY period_start DESC, id DESC`;
    const rows = db.all(sql, p);
    const out = [];
    for (const r of rows) out.push(await decorateUpload(r));
    res.json(out);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/uploads', (req, res) => {
  schedUpload.array('files', 8)(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    try {
      const { outlet_id, period_type, period_start, foh_hours, boh_hours, note } = req.body;
      if (!outlet_id || !canAccessOutlet(req, outlet_id)) return res.status(403).json({ error: 'No access to this outlet' });
      if (!['week', 'month'].includes(period_type)) return res.status(400).json({ error: 'period_type must be week or month' });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(period_start || '')) return res.status(400).json({ error: 'A valid period start (YYYY-MM-DD) is required' });
      const who = req.session?.user?.username || req.session?.user?.name || null;
      db.run(`INSERT INTO schedule_uploads (outlet_id, period_type, period_start, foh_hours, boh_hours, note, created_at, created_by)
              VALUES (?,?,?,?,?,?,?,?)`,
        [outlet_id, period_type, period_start, parseFloat(foh_hours) || 0, parseFloat(boh_hours) || 0, note || null, new Date().toISOString(), who]);
      const upId = db.get(`SELECT last_insert_rowid() AS id`).id;
      if (!fsx.existsSync(SCHED_DIR)) fsx.mkdirSync(SCHED_DIR, { recursive: true });
      for (const f of (req.files || [])) {
        const ext = SCHED_EXT[f.mimetype] || '';
        const fname = `${upId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`;
        fsx.writeFileSync(pathx.join(SCHED_DIR, fname), f.buffer);
        db.run(`INSERT INTO schedule_upload_files (upload_id, file, name, mime, size) VALUES (?,?,?,?,?)`,
          [upId, fname, (f.originalname || 'schedule').slice(0, 120), f.mimetype, f.size]);
      }
      db.saveDB();
      res.json({ success: true, id: upId });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
});

router.get('/uploads/:id/files/:fileId', (req, res) => {
  try {
    const f = db.get(`SELECT f.*, u.outlet_id FROM schedule_upload_files f JOIN schedule_uploads u ON u.id = f.upload_id WHERE f.id = ? AND f.upload_id = ?`, [req.params.fileId, req.params.id]);
    if (!f) return res.status(404).send('Not found');
    if (!canAccessOutlet(req, f.outlet_id)) return res.status(403).send('No access');
    const p = pathx.join(SCHED_DIR, pathx.basename(f.file));
    if (!fsx.existsSync(p)) return res.status(404).send('File missing');
    res.setHeader('Content-Type', f.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', (req.query.download === '1' ? 'attachment' : 'inline') + '; filename="' + String(f.name || 'schedule').replace(/[^\w .()-]/g, '') + '"');
    fsx.createReadStream(p).pipe(res);
  } catch (e) { res.status(500).send(e.message); }
});

router.delete('/uploads/:id', (req, res) => {
  if (!isAdminReq(req)) return res.status(403).json({ error: 'Admin only' });
  try {
    const files = db.all(`SELECT file FROM schedule_upload_files WHERE upload_id = ?`, [req.params.id]);
    for (const f of files) { try { fsx.unlinkSync(pathx.join(SCHED_DIR, pathx.basename(f.file))); } catch (e) {} }
    db.run(`DELETE FROM schedule_upload_files WHERE upload_id = ?`, [req.params.id]);
    db.run(`DELETE FROM schedule_uploads WHERE id = ?`, [req.params.id]);
    db.saveDB();
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
