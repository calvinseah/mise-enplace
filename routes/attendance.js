'use strict';
const express = require('express');
const bcrypt  = require('bcryptjs');
const router  = express.Router();
const db      = require('../database');
const { writeLog } = require('./audit');

// Active staff for clock-in (pin must exist AND be active)
router.get('/active-staff', (req, res) => {
  try {
    const staff = db.all(
      `SELECT id, name, role FROM staff
       WHERE is_active=1
       ORDER BY name`
    );
    res.json(staff);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Check current clock-in status
router.get('/current/:staffId', (req, res) => {
  try {
    const record = db.get(
      `SELECT * FROM attendance WHERE staff_id=? AND clock_out IS NULL
       ORDER BY clock_in DESC LIMIT 1`,
      [req.params.staffId]
    );
    res.json({ active: !!record, record: record || null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Holiday check
router.get('/holiday-check', (req, res) => {
  try {
    const date = req.query.date || sgToday();
    const holiday = db.get(`SELECT * FROM public_holidays WHERE date=?`, [date]);
    res.json({ isHoliday: !!holiday, holiday: holiday || null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Active outlets for clock-in
router.get('/outlets', (req, res) => {
  try {
    res.json(db.all(`SELECT id, name FROM outlets WHERE is_active=1 AND name NOT LIKE '%Novena%' ORDER BY name`));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Verify PIN
router.post('/verify-pin', async (req, res) => {
  const { staffId, pin } = req.body;
  if (!staffId || !pin) return res.status(400).json({ error: 'staffId and pin required' });
  try {
    // Check lockout
    const lockout = db.get(`SELECT * FROM pin_lockouts WHERE staff_id=?`, [staffId]);
    if (lockout?.locked_until && new Date(lockout.locked_until) > new Date()) {
      const mins = Math.ceil((new Date(lockout.locked_until) - new Date()) / 60000);
      return res.status(429).json({ error: `Locked. Try again in ${mins} minute(s).`, locked: true });
    }

    const staff = db.get(`SELECT pin, pin_active FROM staff WHERE id=? AND is_active=1`, [staffId]);
    if (!staff?.pin) return res.status(404).json({ error: 'Staff not found' });
    if (!staff.pin_active) return res.status(403).json({ error: 'PIN is currently deactivated. Please see your manager.' });

    const match = await bcrypt.compare(String(pin), staff.pin);
    if (!match) {
      const attempts = (lockout?.attempts || 0) + 1;
      const lockedUntil = attempts >= 3 ? new Date(Date.now() + 5 * 60000).toISOString() : null;
      db.run(
        `INSERT INTO pin_lockouts (staff_id, attempts, locked_until) VALUES (?,?,?)
         ON CONFLICT(staff_id) DO UPDATE SET attempts=?, locked_until=?`,
        [staffId, attempts, lockedUntil, attempts, lockedUntil]
      );
      if (lockedUntil) return res.status(429).json({ error: 'Too many attempts. Locked for 5 minutes.', locked: true });
      return res.status(401).json({ error: 'Incorrect PIN. Please try again.', attemptsLeft: 3 - attempts });
    }

    db.run(`DELETE FROM pin_lockouts WHERE staff_id=?`, [staffId]);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Clock in (with outlet)
// ── Geo-fencing ───────────────────────────────────────────────────────────────
function haversineM(lat1, lng1, lat2, lng2) {
  const R = 6371000, toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat/2)**2 + Math.cos(toRad(lat1))*Math.cos(toRad(lat2))*Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
// ── Singapore time ────────────────────────────────────────────────────────────
// The server runs UTC; the business runs SGT (UTC+8). Every "what date is this"
// question must be answered in SGT, or anything before 08:00 local falls on the
// previous UTC date — which is most of a bakery's shifts. Queries already do this
// with date(clock_in,'+8 hours'); these helpers are the JS-side equivalent so the
// two never disagree.
const SG_OFFSET_MS = 8 * 3600 * 1000;
function sgDate(iso) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return null;
  return new Date(t + SG_OFFSET_MS).toISOString().slice(0, 10);
}
function sgToday() { return sgDate(new Date().toISOString()); }
function sgMonth() { return sgToday().slice(0, 7); }
function sgDaysAgo(n) { return sgDate(new Date(Date.now() - n * 86400000).toISOString()); }

// Geofence policy. Soft = never blocks, only records distance + raises geo_flagged
// for the manager review page. Set to true to HARD-BLOCK clock-ins that are beyond
// the outlet radius. Missing/denied GPS is ALWAYS soft regardless of this flag,
// because iOS Safari permanently blocks location after one "Don't Allow" — hard-
// blocking it would lock on-site staff out with no way to re-prompt.
const BLOCK_WHEN_TOO_FAR = true;  // armed 2026-12-11: hard-block clock-in/out when GPS shows >1km from outlet
// Require a GPS fix to clock in/out. When true, a missing/denied location is BLOCKED
// (not just flagged) unless a manager authorises it with their login at the terminal.
const REQUIRE_LOCATION = true;

// Returns null when geo isn't enforced (logged-in manager/admin, or outlet has no
// pin), otherwise { within, distance, radius } or { noLocation:true }.
function geoCheck(req, outletId, lat, lng) {
  // Geofence applies to EVERYONE incl. managers (2026-12-14): session bypass removed.
  if (!outletId) return null;
  const o = db.get('SELECT lat, lng, COALESCE(radius_m,1000) AS radius_m FROM outlets WHERE id=?', [outletId]);
  if (!o || o.lat == null || o.lng == null) return null;   // outlet not pinned → can't enforce
  if (lat == null || lng == null || isNaN(Number(lat)) || isNaN(Number(lng))) return { noLocation: true };
  const dist = Math.round(haversineM(Number(o.lat), Number(o.lng), Number(lat), Number(lng)));
  return { within: dist <= o.radius_m, distance: dist, radius: o.radius_m };
}

router.post('/clock-in', async (req, res) => {
  const { staffId, outletId, lat, lng } = req.body;
  if (!staffId) return res.status(400).json({ error: 'staffId required' });
  try {
    const active = db.get(`SELECT id FROM attendance WHERE staff_id=? AND clock_out IS NULL`, [staffId]);
    if (active) return res.status(400).json({ error: 'Already clocked in' });
    const geo = geoCheck(req, outletId, lat, lng);
    // Hard geofence: block off-site (BLOCK_WHEN_TOO_FAR) and missing GPS (REQUIRE_LOCATION).
    let geoFlagged = 0; let overrideNote = null;
    if (geo) {
      if (geo.noLocation) {
        geoFlagged = 1;
        if (REQUIRE_LOCATION) return res.status(403).json({ error: 'location_required',
          message: 'Location Services are off or blocked for this phone. Turn on location to clock in.' });
      } else if (!geo.within) {
        geoFlagged = 1;
        if (BLOCK_WHEN_TOO_FAR) {
          const dStr = geo.distance >= 1000 ? (geo.distance/1000).toFixed(1)+'km' : geo.distance+'m';
          return res.status(403).json({ error: 'too_far',
            message: `You're about ${dStr} from the outlet. Move closer and try again.` });
        }
      }
    }
    const geoDist = geo && Number.isFinite(geo.distance) ? geo.distance : null;
    const now   = new Date().toISOString();
    const today = sgDate(now);              // SGT date, not the UTC one
    const holiday = db.get(`SELECT * FROM public_holidays WHERE date=?`, [today]);
    db.run(
      `INSERT INTO attendance (staff_id, outlet_id, clock_in, is_public_holiday, geo_distance_m, geo_flagged, notes)
       VALUES (?,?,?,?,?,?,?)`,
      [staffId, outletId || null, now, holiday ? 1 : 0, geoDist, geoFlagged, overrideNote]
    );
    const record = db.get(
      `SELECT * FROM attendance WHERE staff_id=? AND clock_out IS NULL ORDER BY id DESC LIMIT 1`,
      [staffId]
    );
    res.json({ success: true, record, holiday: holiday || null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Auto-break policy (applied at clock-out when no break was recorded):
//   under 6h → 0   ·   6h to under 8h → 30 min   ·   8h+ → 60 min per full 8 hours
//   (so 8–16h → 60, 16–24h → 120, 24h+ → 180, and so on).
function autoBreakMins(grossMins) {
  const h = grossMins / 60;
  if (h < 6) return 0;
  if (h < 8) return 30;
  return 60 * Math.floor(h / 8);
}

// ── Naughty list ─────────────────────────────────────────────────────────────
// Stamp any shift still open after its own day as a missed clock-out. This runs
// on a schedule and whenever the list is viewed, so clocking someone out later
// doesn't erase the record that they missed it.
function flagMissedClockouts() {
  try {
    const today = sgToday();
    db.run(
      `UPDATE attendance SET missed_clockout=1
       WHERE clock_out IS NULL AND date(clock_in,'+8 hours') < ?
         AND (missed_clockout IS NULL OR missed_clockout=0)`,
      [today]
    );
  } catch (e) { /* db may not be ready at boot; the interval will catch up */ }
}
setTimeout(flagMissedClockouts, 60 * 1000);           // shortly after startup
setInterval(flagMissedClockouts, 3 * 60 * 60 * 1000); // every 3 hours

// Clock out
router.post('/clock-out', async (req, res) => {
  const { staffId, attendanceId, breakMinutes = 0, clockOutTime, lat, lng } = req.body;
  if (!staffId && !attendanceId) return res.status(400).json({ error: 'staffId or attendanceId required' });
  try {
    let record;
    if (attendanceId) {
      record = db.get(
        `SELECT a.*, s.staff_type, s.monthly_salary, s.hourly_rate
         FROM attendance a JOIN staff s ON a.staff_id=s.id
         WHERE a.id=? AND a.clock_out IS NULL`,
        [attendanceId]
      );
    } else {
      record = db.get(
        `SELECT a.*, s.staff_type, s.monthly_salary, s.hourly_rate
         FROM attendance a JOIN staff s ON a.staff_id=s.id
         WHERE a.staff_id=? AND a.clock_out IS NULL ORDER BY a.clock_in DESC LIMIT 1`,
        [staffId]
      );
    }
    if (!record) return res.status(400).json({ error: 'No active clock-in found' });
    const geo = geoCheck(req, record.outlet_id, lat, lng);
    // Same hard policy on clock-out.
    let coNote = null;
    if (geo) {
      if (geo.noLocation) {
        if (REQUIRE_LOCATION) return res.status(403).json({ error: 'location_required',
          message: 'Location Services are off or blocked for this phone. Turn on location to clock out.' });
      } else if (!geo.within && BLOCK_WHEN_TOO_FAR) {
        const dStr = geo.distance >= 1000 ? (geo.distance/1000).toFixed(1)+'km' : geo.distance+'m';
        return res.status(403).json({ error: 'too_far',
          message: `You're about ${dStr} from the outlet. Move closer and try again.` });
      }
    }
    const now = clockOutTime ? new Date(clockOutTime) : new Date();
    const grossMins  = (now - new Date(record.clock_in)) / 60000;
    // Use any recorded break (manual or tracked); otherwise auto-apply 1h per full 7h.
    const trackedRow = db.get('SELECT COALESCE(SUM(duration_mins),0) AS m FROM breaks WHERE attendance_id=?', [record.id]);
    let effBreakMins = Math.max(Number(breakMinutes) || 0, trackedRow ? Number(trackedRow.m) || 0 : 0);
    if (effBreakMins <= 0) effBreakMins = autoBreakMins(grossMins);
    const workedMins = Math.max(0, grossMins - effBreakMins);
    const totalHours = Math.round((workedMins / 60) * 100) / 100;
    const staff = db.get(`SELECT * FROM staff WHERE id=?`, [record.staff_id]);
    const { cost } = db.computeShiftCost(staff, totalHours, record.is_public_holiday);
    db.run(
      `UPDATE attendance SET clock_out=?,break_minutes=?,total_hours=?,total_cost=? WHERE id=?`,
      [now.toISOString(), effBreakMins, totalHours, cost, record.id]
    );
    if (coNote) db.run(`UPDATE attendance SET notes=TRIM(COALESCE(notes,'')||' '||?), geo_flagged=1 WHERE id=?`, [coNote, record.id]);
    db.run(`UPDATE breaks SET break_end=?,duration_mins=0 WHERE attendance_id=? AND break_end IS NULL`, [now.toISOString(), record.id]);
    const actorU = req.session?.user?.username || 'system';
    const sName = db.get('SELECT name FROM staff WHERE id=?', [record.staff_id])?.name || '';
    writeLog(actorU, 'clock_out', 'attendance', record.id, sName, { time: now.toISOString(), hours: totalHours, cost });
    db.saveDB();
    res.json({ success: true, totalHours, totalCost: cost });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Manager: get records (with outlet filter)
router.get('/records', (req, res) => {
  try {
    const { from, to, staffId, outletId } = req.query;
    let sql = `
      SELECT a.*, s.name as staff_name, s.role, s.staff_type, s.edit_locked,
             ph.name as holiday_name,
             o.name as outlet_name,
             (SELECT b.break_start FROM breaks b WHERE b.attendance_id=a.id AND b.break_end IS NULL ORDER BY b.id DESC LIMIT 1) as break_started
      FROM attendance a
      JOIN staff s ON a.staff_id=s.id
      LEFT JOIN public_holidays ph ON date(a.clock_in,'+8 hours')=ph.date
      LEFT JOIN outlets o ON a.outlet_id=o.id
      WHERE 1=1`;
    const params = [];
    if (from)     { sql += ` AND date(a.clock_in,'+8 hours')>=?`; params.push(from); }
    if (to)       { sql += ` AND date(a.clock_in,'+8 hours')<=?`; params.push(to); }
    if (staffId)  { sql += ` AND a.staff_id=?`;               params.push(staffId); }
    if (outletId) { sql += ` AND a.outlet_id=?`;              params.push(outletId); }
    sql += ` ORDER BY a.clock_in DESC`;
    const rows = db.all(sql, params);
    // Managers (non-admins) must not see full-timers' salary-derived cost.
    // Hide it server-side so it isn't even sent to the browser; part-timers stay visible.
    const isAdmin = req.session?.user?.role === 'admin';
    if (!isAdmin) {
      rows.forEach(r => { if (r.staff_type === 'fulltime') r.total_cost = null; });
    }
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Manager: a flagged clock-in (far from the outlet) checked and OK'd. Keeps the distance, clears the flag.
router.post('/records/:id/geo-ok', (req, res) => {
  try {
    const u = req.session?.user;
    if (!u || !['admin','manager'].includes(u.role)) return res.status(401).json({ error: 'Unauthorised' });
    const rec = db.get(`SELECT a.id, a.geo_flagged, s.name FROM attendance a JOIN staff s ON a.staff_id=s.id WHERE a.id=?`, [req.params.id]);
    if (!rec) return res.status(404).json({ error: 'Shift not found' });
    db.run(`UPDATE attendance SET geo_flagged=0, notes=TRIM(COALESCE(notes,'') || ' Location checked by ' || ?) WHERE id=?`, [u.username, rec.id]);
    writeLog(u.username, 'geo_ok', 'attendance', rec.id, rec.name, {});
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Amend record
router.put('/records/:id', (req, res) => {
  if (req.body && req.body.deleteShift === true) {
    const u = req.session && req.session.user;
    if (!u || u.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    try {
      db.run('DELETE FROM attendance WHERE id=?', [req.params.id]);
      return res.json({ success: true, deleted: true });
    } catch(e) { return res.status(500).json({ error: e.message }); }
  }

  // Must be logged in to amend. The route previously had no server-side gate for
  // ordinary edits — the manager UI was the only thing restricting access, which
  // is not a control. Require an authenticated session here.
  const actor = req.session && req.session.user;
  if (!actor) return res.status(401).json({ error: 'Please log in to amend a shift.' });

  const { clockIn, clockOut, breakMinutes, isPublicHoliday, outletId, notes, amendedBy } = req.body;
  try {
    const record = db.get(
      `SELECT a.*, s.staff_type, s.monthly_salary, s.hourly_rate, s.edit_locked
       FROM attendance a JOIN staff s ON a.staff_id=s.id WHERE a.id=?`,
      [req.params.id]
    );
    if (!record) return res.status(404).json({ error: 'Record not found' });

    // ── Edit lock ─────────────────────────────────────────────────────────────
    // Admin-managed list of protected staff. A locked person's hours can only be
    // amended by an admin, never by a manager (this is how a manager is kept from
    // editing their own hours — lock their record). Admins are exempt.
    if (actor.role !== 'admin' && record.edit_locked) {
      return res.status(403).json({
        error: "This person's hours are locked and can only be changed by an admin."
      });
    }
    const ci  = new Date(clockIn || record.clock_in);
    const co  = clockOut ? new Date(clockOut) : null;
    let totalHours = record.total_hours;
    let totalCost  = record.total_cost;
    if (co) {
      const workedMins = (co - ci) / 60000 - Number(breakMinutes ?? record.break_minutes ?? 0);
      totalHours = Math.round((workedMins / 60) * 100) / 100;
      const ph = isPublicHoliday !== undefined ? isPublicHoliday : record.is_public_holiday;
      const { cost } = db.computeShiftCost(record, totalHours, ph);
      totalCost = cost;
    }
    db.run(
      `UPDATE attendance SET clock_in=?,clock_out=?,break_minutes=?,total_hours=?,total_cost=?,
       is_public_holiday=?,outlet_id=?,notes=?,is_amended=1,amended_by=?,amended_at=? WHERE id=?`,
      [clockIn || record.clock_in, clockOut || record.clock_out,
       breakMinutes ?? record.break_minutes, totalHours, totalCost,
       isPublicHoliday !== undefined ? (isPublicHoliday ? 1 : 0) : record.is_public_holiday,
       outletId !== undefined ? outletId : record.outlet_id,
       notes !== undefined ? notes : record.notes,
       actor.name || actor.username || amendedBy || 'Manager', new Date().toISOString(),
       req.params.id]
    );
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Public holidays CRUD
router.get('/holidays', (req, res) => {
  try { res.json(db.all(`SELECT * FROM public_holidays ORDER BY date`)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
router.post('/holidays', (req, res) => {
  const { date, name } = req.body;
  if (!date || !name) return res.status(400).json({ error: 'date and name required' });
  try { db.run(`INSERT OR REPLACE INTO public_holidays (date,name) VALUES (?,?)`, [date, name]); res.json({ success: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
router.delete('/holidays/:id', (req, res) => {
  try { db.run(`DELETE FROM public_holidays WHERE id=?`, [req.params.id]); res.json({ success: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});


// ── PUBLIC: Staff shift history via NRIC lookup ───────────────────────────────
router.get('/my-shifts', (req, res) => {
  const { nric, from, to } = req.query;
  if (!nric || nric.length < 4) return res.status(400).json({ error: 'NRIC required' });
  try {
    // Find staff by last 4 of NRIC or full encrypted NRIC
    const { decryptField } = require('../database');
    const last4 = nric.slice(-4).toUpperCase();
    const allStaff = require('../database').all(
      `SELECT id, name, role, nric_last4, nric_full_enc FROM staff WHERE is_active=1`
    );

    // Match by last 4, then verify full NRIC if provided and stored
    const matched = allStaff.filter(s => {
      if (s.nric_last4 && s.nric_last4.toUpperCase() === last4) return true;
      const full = decryptField(s.nric_full_enc);
      if (full && full.toUpperCase() === nric.toUpperCase()) return true;
      return false;
    });

    if (!matched.length) return res.status(404).json({ error: 'No staff found with that NRIC.' });
    const staff = matched[0];

    const fromDate = from || sgDaysAgo(30);
    const toDate   = to   || sgToday();

    const records = require('../database').all(
      `SELECT a.clock_in, a.clock_out, a.total_hours, a.break_minutes, a.is_public_holiday,
              o.name as outlet_name
       FROM attendance a
       LEFT JOIN outlets o ON a.outlet_id=o.id
       WHERE a.staff_id=? AND date(a.clock_in,'+8 hours')>=? AND date(a.clock_in,'+8 hours')<=?
         AND a.clock_out IS NOT NULL
       ORDER BY a.clock_in DESC`,
      [staff.id, fromDate, toDate]
    );

    const totalHours = records.reduce((s,r) => s + (r.total_hours||0), 0);

    res.json({
      name: staff.name,
      role: staff.role,
      from: fromDate,
      to: toDate,
      totalHours: Math.round(totalHours*100)/100,
      shifts: records.map(r => ({
        date:        sgDate(r.clock_in),
        clockIn:     r.clock_in,
        clockOut:    r.clock_out,
        hours:       r.total_hours || 0,
        breakMins:   r.break_minutes || 0,
        isPublicHoliday: r.is_public_holiday === 1,
        outlet:      r.outlet_name || null,
      }))
    });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ── Missed clock-out: staff clocked in but no clock-out from previous days ────
router.get('/missed-clockout', (req, res) => {
  try {
    const today = sgToday();
    // Find records where clock_in is before today and clock_out is null
    const missed = require('../database').all(
      `SELECT a.id, a.clock_in, a.staff_id, s.name as staff_name, o.name as outlet_name
       FROM attendance a
       JOIN staff s ON a.staff_id = s.id
       LEFT JOIN outlets o ON a.outlet_id = o.id
       WHERE a.clock_out IS NULL
         AND date(a.clock_in,'+8 hours') < ?
       ORDER BY a.clock_in DESC`,
      [today]
    );
    res.json(missed);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Naughty list — staff with missed clock-outs, tallied for a month (default: current)
router.get('/naughty-list', (req, res) => {
  try {
    flagMissedClockouts(); // make sure the tally is up to date when viewed
    const month = req.query.month || sgMonth(); // YYYY-MM
    const people = require('../database').all(
      `SELECT s.id, s.name, COUNT(*) AS misses,
              GROUP_CONCAT(DISTINCT date(a.clock_in,'+8 hours')) AS dates,
              MAX(a.clock_in) AS last_miss
       FROM attendance a JOIN staff s ON a.staff_id=s.id
       WHERE a.missed_clockout=1 AND strftime('%Y-%m',date(a.clock_in,'+8 hours'))=?
       GROUP BY s.id
       ORDER BY misses DESC, last_miss DESC`,
      [month]
    );
    const total = people.reduce((n, r) => n + r.misses, 0);
    res.json({ month, total, people });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ── Break management ──────────────────────────────────────────────────────────
const BREAK_LIMIT_MINS = 60;

// GET current break status for a staff member
router.get('/break-status/:staffId', (req, res) => {
  try {
    const db = require('../database');
    // Get active attendance record
    const attendance = db.get(
      `SELECT * FROM attendance WHERE staff_id=? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1`,
      [req.params.staffId]
    );
    if (!attendance) return res.json({ clocked_in: false });

    // Get total break minutes used so far
    const breaks = db.all(`SELECT * FROM breaks WHERE attendance_id=?`, [attendance.id]);
    const totalBreakMins = breaks.reduce((sum, b) => sum + (b.duration_mins || 0), 0);
    const activeBreak = breaks.find(b => !b.break_end);

    res.json({
      clocked_in: true,
      attendance_id: attendance.id,
      on_break: !!activeBreak,
      active_break_id: activeBreak?.id || null,
      active_break_start: activeBreak?.break_start || null,
      total_break_mins: totalBreakMins,
      break_limit_mins: BREAK_LIMIT_MINS,
      break_remaining_mins: Math.max(0, BREAK_LIMIT_MINS - totalBreakMins)
    });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// POST start break
router.post('/break/start', (req, res) => {
  const { staffId } = req.body;
  if (!staffId) return res.status(400).json({ error: 'staffId required' });
  try {
    const db = require('../database');
    const attendance = db.get(
      `SELECT * FROM attendance WHERE staff_id=? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1`,
      [staffId]
    );
    if (!attendance) return res.status(400).json({ error: 'Not clocked in' });

    // Check for existing active break
    const activeBreak = db.get(`SELECT * FROM breaks WHERE attendance_id=? AND break_end IS NULL`, [attendance.id]);
    if (activeBreak) return res.status(400).json({ error: 'Already on break' });

    // Check if break limit reached
    const breaks = db.all(`SELECT * FROM breaks WHERE attendance_id=?`, [attendance.id]);
    const totalBreakMins = breaks.reduce((sum, b) => sum + (b.duration_mins || 0), 0);
    if (totalBreakMins >= BREAK_LIMIT_MINS) return res.status(400).json({ error: 'Break limit of 60 minutes reached' });

    db.run(`INSERT INTO breaks (attendance_id, break_start) VALUES (?,?)`, [attendance.id, new Date().toISOString()]);
    res.json({ success: true, message: 'Break started' });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// POST end break
router.post('/break/end', (req, res) => {
  const { staffId } = req.body;
  if (!staffId) return res.status(400).json({ error: 'staffId required' });
  try {
    const db = require('../database');
    const attendance = db.get(
      `SELECT * FROM attendance WHERE staff_id=? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1`,
      [staffId]
    );
    if (!attendance) return res.status(400).json({ error: 'Not clocked in' });

    const activeBreak = db.get(`SELECT * FROM breaks WHERE attendance_id=? AND break_end IS NULL`, [attendance.id]);
    if (!activeBreak) return res.status(400).json({ error: 'Not on break' });

    // Calculate duration, cap at remaining allowance
    const breaks = db.all(`SELECT * FROM breaks WHERE attendance_id=? AND id != ?`, [attendance.id, activeBreak.id]);
    const usedMins = breaks.reduce((sum, b) => sum + (b.duration_mins || 0), 0);
    const remaining = BREAK_LIMIT_MINS - usedMins;

    const startTime = new Date(activeBreak.break_start);
    const endTime = new Date();
    let durationMins = Math.round((endTime - startTime) / 60000);
    durationMins = Math.min(durationMins, remaining); // cap at remaining allowance

    const breakEnd = new Date(startTime.getTime() + durationMins * 60000).toISOString();
    db.run(`UPDATE breaks SET break_end=?, duration_mins=? WHERE id=?`, [breakEnd, durationMins, activeBreak.id]);

    // Update total break_minutes on attendance
    const newTotal = usedMins + durationMins;
    db.run(`UPDATE attendance SET break_minutes=? WHERE id=?`, [newTotal, attendance.id]);
    db.saveDB();

    res.json({ success: true, duration_mins: durationMins, total_break_mins: newTotal });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ── Geo-flagged clock-ins ─────────────────────────────────────────────────────
router.get('/geo-flagged', (req, res) => {
  try {
    const db = require('../database');
    const today = sgToday();
    const flagged = db.all(
      `SELECT a.id, a.clock_in, a.geo_distance_m, s.name as staff_name, o.name as outlet_name
       FROM attendance a
       JOIN staff s ON a.staff_id = s.id
       LEFT JOIN outlets o ON a.outlet_id = o.id
       WHERE a.geo_flagged = 1 AND date(a.clock_in,'+8 hours') = ?
       ORDER BY a.clock_in DESC`,
      [today]
    );
    res.json(flagged);
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ── Off in Lieu calculation ───────────────────────────────────────────────────
// Full-timers: hours over 44/week ÷ 10 = OIL days earned
router.post('/calculate-oil', (req, res) => {
  if (!req.session?.user || (req.session.user.role !== 'admin' && req.session.user.role !== 'manager'))
    return res.status(403).json({ error: 'Unauthorised' });

  const { staffId, from, to } = req.body;
  if (!staffId || !from || !to) return res.status(400).json({ error: 'Missing params' });

  try {
    const staff = db.get('SELECT * FROM staff WHERE id=? AND staff_type=?', [staffId, 'fulltime']);
    if (!staff) return res.status(400).json({ error: 'Staff not found or not full-time' });

    // Get all attendance records in range
    const records = db.all(
      `SELECT clock_in, clock_out, total_hours FROM attendance
       WHERE staff_id=? AND clock_in>=? AND clock_in<=? AND clock_out IS NOT NULL`,
      [staffId, from + 'T00:00:00Z', to + 'T23:59:59Z']
    );

    // Group by ISO week
    const weeks = {};
    records.forEach(r => {
      const d = new Date(r.clock_in);
      // Get Monday of the week
      const mon = new Date(d);
      mon.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
      const weekKey = mon.toISOString().slice(0, 10);
      if (!weeks[weekKey]) weeks[weekKey] = 0;
      weeks[weekKey] += r.total_hours || 0;
    });

    // Calculate OIL
    let totalOilHours = 0;
    const weekBreakdown = Object.entries(weeks).map(([week, hours]) => {
      const overtime = Math.max(0, hours - 44);
      totalOilHours += overtime;
      return { week, hours: Math.round(hours * 100) / 100, overtime: Math.round(overtime * 100) / 100 };
    });

    const oilDays = Math.floor(totalOilHours / 10);

    res.json({
      staffId,
      staffName: staff.name,
      from, to,
      weekBreakdown,
      totalOilHours: Math.round(totalOilHours * 100) / 100,
      oilDays,
      message: `${totalOilHours.toFixed(1)} hours over 44/wk = ${oilDays} OIL day${oilDays !== 1 ? 's' : ''}`
    });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Apply OIL days to entitlement ─────────────────────────────────────────────
router.post('/apply-oil', (req, res) => {
  if (!req.session?.user || (req.session.user.role !== 'admin' && req.session.user.role !== 'manager'))
    return res.status(403).json({ error: 'Unauthorised' });

  const { staffId, oilDays, year } = req.body;
  if (!staffId || !oilDays || oilDays <= 0) return res.status(400).json({ error: 'Invalid params' });

  try {
    const yr = year || new Date().getFullYear();
    // Ensure OIL entitlement exists
    const existing = db.get(
      'SELECT * FROM leave_entitlements WHERE staff_id=? AND year=? AND leave_type=?',
      [staffId, yr, 'Off in Lieu']
    );
    if (existing) {
      db.run('UPDATE leave_entitlements SET total_days=total_days+? WHERE staff_id=? AND year=? AND leave_type=?',
        [oilDays, staffId, yr, 'Off in Lieu']);
    } else {
      db.run('INSERT INTO leave_entitlements (staff_id, year, leave_type, total_days, used_days) VALUES (?,?,?,?,0)',
        [staffId, yr, 'Off in Lieu', oilDays]);
    }

    const { writeLog } = require('./audit');
    const sName = db.get('SELECT name FROM staff WHERE id=?', [staffId])?.name || '';
    writeLog(req.session.user.username, 'add_oil', 'leave_entitlement', staffId, sName, { oilDays, year: yr });
    db.saveDB();

    res.json({ success: true, message: `${oilDays} OIL day${oilDays !== 1 ? 's' : ''} added to ${sName}` });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Manually add a full shift (for staff who never clocked in/out) — admin/manager
router.post('/manual', (req, res) => {
  const user = req.session?.user;
  if (!user || user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  const { staffId, outletId, clockIn, clockOut, breakMinutes = 0, isPublicHoliday = false, notes } = req.body;
  if (!staffId || !clockIn || !clockOut) return res.status(400).json({ error: 'Staff, clock-in and clock-out are required' });
  try {
    const staff = db.get('SELECT * FROM staff WHERE id=?', [staffId]);
    if (!staff) return res.status(404).json({ error: 'Staff not found' });
    const ci = new Date(clockIn), co = new Date(clockOut);
    const grossMins = (co - ci) / 60000;
    if (!(grossMins > 0)) return res.status(400).json({ error: 'Clock-out must be after clock-in' });
    const brk = Number(breakMinutes) || 0;
    const totalHours = Math.round((Math.max(0, grossMins - brk) / 60) * 100) / 100;
    const ph = isPublicHoliday ? 1 : 0;
    const { cost } = db.computeShiftCost(staff, totalHours, ph);
    db.run(
      `INSERT INTO attendance (staff_id, outlet_id, clock_in, clock_out, break_minutes, total_hours, total_cost, is_public_holiday, notes, is_amended, amended_by, amended_at)
       VALUES (?,?,?,?,?,?,?,?,?,1,?,?)`,
      [staffId, outletId || null, ci.toISOString(), co.toISOString(), brk, totalHours, cost, ph,
       notes || 'Manually added', user.username, new Date().toISOString()]
    );
    res.json({ success: true, totalHours, cost });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Edit-lock management (admin only) ─────────────────────────────────────────
// Lock a staff member so managers cannot amend their attendance (admins always
// can). This is the admin-controlled protected list.
router.get('/edit-locks', (req, res) => {
  const u = req.session && req.session.user;
  if (!u || u.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  try {
    res.json(db.all(
      `SELECT id, name, role, edit_locked FROM staff WHERE is_active=1
       ORDER BY edit_locked DESC, name`
    ));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/edit-lock', (req, res) => {
  const u = req.session && req.session.user;
  if (!u || u.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  const { staffId, locked } = req.body;
  if (!staffId) return res.status(400).json({ error: 'staffId required' });
  try {
    db.run('UPDATE staff SET edit_locked=? WHERE id=?', [locked ? 1 : 0, staffId]);
    const sName = db.get('SELECT name FROM staff WHERE id=?', [staffId])?.name || '';
    writeLog(u.username, locked ? 'edit_lock' : 'edit_unlock', 'staff', staffId, sName, {});
    res.json({ success: true, staffId, locked: locked ? 1 : 0 });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Staff self-service availability (identity: name + NRIC last 4) ────────────
// Public (see PUBLIC_ATT). Staff submit when they can work; it feeds the roster
// builder's availability view. No PIN — a name + NRIC last-4 match is enough.
function staffByNameNric(name, nric4) {
  if (!name || !nric4) return null;
  const rows = db.all(`SELECT id, name, role, nric_last4 FROM staff WHERE is_active=1 AND lower(name)=lower(?)`, [String(name).trim()]);
  return rows.find(r => String(r.nric_last4 || '').trim() === String(nric4).trim()) || null;
}

// Verify + return the staff member's current availability (for prefill / editing)
router.get('/availability', (req, res) => {
  const s = staffByNameNric(req.query.name, req.query.nric4);
  if (!s) return res.status(401).json({ error: "That name and NRIC don't match our records." });
  try {
    const rows = db.all(
      `SELECT outlet_id, year, month, day, available, start_min, end_min
       FROM roster_availability WHERE staff_id=?`, [s.id]);
    res.json({ ok: true, staffId: s.id, name: s.name, role: s.role, rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Save availability for the chosen outlets (same week picks apply to each)
router.post('/availability', (req, res) => {
  const { name, nric4, outletIds, entries } = req.body;
  const s = staffByNameNric(name, nric4);
  if (!s) return res.status(401).json({ error: "That name and NRIC don't match our records." });
  if (!Array.isArray(outletIds) || !outletIds.length) return res.status(400).json({ error: 'Pick at least one outlet.' });
  if (!Array.isArray(entries)) return res.status(400).json({ error: 'Nothing to save.' });
  const toMin = t => { const m=/^(\d{1,2}):(\d{2})$/.exec(String(t||'')); if(!m) return null; const h=+m[1], mi=+m[2]; if(h>23||mi>59) return null; return h*60+mi; };
  try {
    for (const oid of outletIds) {
      for (const e of entries) {
        if (!e.year || !e.month || !e.day) continue;
        let avail = e.available ? 1 : 0, sm = null, em = null;
        if (avail) { sm = toMin(e.start); em = toMin(e.end); if (sm==null || em==null || em<=sm) { avail=0; sm=null; em=null; } }
        db.run(
          `INSERT INTO roster_availability (staff_id, outlet_id, year, month, day, available, start_min, end_min)
           VALUES (?,?,?,?,?,?,?,?)
           ON CONFLICT(staff_id,outlet_id,year,month,day) DO UPDATE SET available=excluded.available, start_min=excluded.start_min, end_min=excluded.end_min`,
          [s.id, oid, e.year, e.month, e.day, avail, sm, em]);
      }
    }
    db.saveDB();
    res.json({ success: true, staffId: s.id, name: s.name });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
