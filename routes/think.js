'use strict';
// Read-only figures for MISE Think (think.hellomise.ai).
// Has its own key, separate from staff and manager logins. Only reads, never
// changes anything. Switched off unless THINK_KEY is set in Railway.
const express = require('express');
const crypto = require('crypto');
const db = require('../database');

const router = express.Router();
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();

router.use((req, res, next) => {
  const key = process.env.THINK_KEY || '';
  if (key.length < 24) return res.status(404).json({ error: 'The Think link is not switched on.' });
  const given = /^Bearer (.+)$/.exec(req.get('authorization') || '');
  if (!given || !crypto.timingSafeEqual(hash(given[1]), hash(key))) return res.status(401).json({ error: 'Wrong key.' });
  res.set('Cache-Control', 'no-store');
  next();
});

// Times are stored in UTC; the day and month are Singapore's.
const SGDAY = "date(a.clock_in,'+8 hours')";
// "Today" is the trading day, which turns at 5 am like Order's, so wages and sales cover the same hours.
const BIZDAY = "date(a.clock_in,'+3 hours')";

// Same rule as clock-out in attendance.js: a recorded break wins, otherwise the automatic one.
function autoBreakMins(grossMins) {
  const h = grossMins / 60;
  if (h < 6) return 0;
  if (h < 8) return 30;
  return 60 * Math.floor(h / 8);
}
// What each open shift has cost so far, as if everyone clocked out now. Nothing is saved.
// Only shifts from today's trading day, so last night's forgotten clock-outs don't count against today's sales.
function openShifts(nowMs, today) {
  const rows = db.all(
    `SELECT a.id, a.outlet_id, a.clock_in, a.is_public_holiday, s.staff_type, s.hourly_rate, s.monthly_salary
       FROM attendance a JOIN staff s ON s.id = a.staff_id
      WHERE a.clock_out IS NULL AND ${BIZDAY} = ?`, [today]);
  return rows.map((r) => {
    const gross = Math.max(0, (nowMs - new Date(r.clock_in).getTime()) / 60000);
    const breaks = db.all('SELECT break_start, break_end, duration_mins FROM breaks WHERE attendance_id = ?', [r.id]);
    let brk = breaks.reduce((n, b) => n + (b.break_end ? Number(b.duration_mins) || 0
      : Math.max(0, (nowMs - new Date(b.break_start).getTime()) / 60000)), 0);
    if (brk <= 0) brk = autoBreakMins(gross);
    const hours = Math.max(0, gross - brk) / 60;
    const { cost } = db.computeShiftCost(r, hours, r.is_public_holiday);
    // No pay rate on file: say so, so the total isn't mistaken for complete.
    const noRate = !(Number(r.staff_type === 'parttime' ? r.hourly_rate : r.monthly_salary) > 0);
    return { outlet_id: r.outlet_id, hours, cost: Number(cost) || 0, noRate };
  });
}

router.get('/summary', (req, res) => {
  try {
    const sg = new Date(Date.now() + 8 * 3600e3).toISOString();
    const month = sg.slice(0, 7);
    const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10); // trading day
    const outlets = db.all('SELECT id, name FROM outlets ORDER BY name');
    const per = (where, params) => db.all(
      `SELECT a.outlet_id, COALESCE(SUM(a.total_hours),0) AS hours, COALESCE(SUM(a.total_cost),0) AS cost, COUNT(*) AS shifts
         FROM attendance a WHERE a.clock_out IS NOT NULL AND ${where} GROUP BY a.outlet_id`, params);
    const day = per(`${BIZDAY} = ?`, [today]);
    const mtd = per(`strftime('%Y-%m', ${SGDAY}) = ?`, [month]);
    const onShift = db.all(
      `SELECT a.outlet_id, COUNT(*) AS n FROM attendance a
        WHERE a.clock_out IS NULL AND a.clock_in >= ? GROUP BY a.outlet_id`,
      [new Date(Date.now() - 18 * 3600e3).toISOString()]);
    const open = openShifts(Date.now(), today);
    const sum = (rows, k) => rows.reduce((n, r) => n + r[k], 0);
    const missed = db.all(
      `SELECT s.name, o.name AS outlet, ${SGDAY} AS day FROM attendance a
         JOIN staff s ON s.id = a.staff_id LEFT JOIN outlets o ON o.id = a.outlet_id
        WHERE a.missed_clockout = 1 AND strftime('%Y-%m', ${SGDAY}) = ?
        ORDER BY a.clock_in DESC`, [month]);
    const pick = (rows, id) => rows.find((r) => r.outlet_id === id) || {};
    const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    res.json({
      day: today,
      byOutlet: outlets.map((o) => ({
        outlet: o.name,
        onShift: pick(onShift, o.id).n || 0,
        todayHours: r2(pick(day, o.id).hours), todayCost: r2(pick(day, o.id).cost),
        // staff still on shift, up to this minute; add to todayHours / todayCost for the full picture
        openHours: r2(sum(open.filter((r) => r.outlet_id === o.id), 'hours')),
        openCost: r2(sum(open.filter((r) => r.outlet_id === o.id), 'cost')),
        openNoRate: open.filter((r) => r.outlet_id === o.id && r.noRate).length,
        monthHours: r2(pick(mtd, o.id).hours), monthCost: r2(pick(mtd, o.id).cost),
      })).filter((o) => o.onShift || o.todayHours || o.monthHours),
      onShift: onShift.reduce((a, r) => a + r.n, 0),
      todayCost: r2(day.reduce((a, r) => a + r.cost, 0)), openCost: r2(sum(open, 'cost')), monthCost: r2(mtd.reduce((a, r) => a + r.cost, 0)),
      monthHours: r2(mtd.reduce((a, r) => a + r.hours, 0)),
      missedThisMonth: missed.length,
      missedRecent: missed.slice(0, 6),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Wages per outlet for any run of trading days (from, to as YYYY-MM-DD), for COL vs sales in Think.
// Finished shifts only, counted on the trading day they started (turns at 5 am, like Order). Wages as Punch
// costs them: no CPF or levies.
router.get('/costs', (req, res) => {
  try {
    const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
    const { from, to } = req.query;
    if (!ok(from) || !ok(to) || from > to) return res.status(400).json({ error: 'Give from and to as YYYY-MM-DD.' });
    if ((new Date(to) - new Date(from)) / 864e5 > 400) return res.status(400).json({ error: 'Pick a shorter period.' });
    const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const rows = db.all(
      `SELECT o.name AS outlet, COALESCE(SUM(a.total_hours),0) AS hours, COALESCE(SUM(a.total_cost),0) AS cost, COUNT(*) AS shifts
         FROM attendance a JOIN outlets o ON o.id = a.outlet_id
        WHERE a.clock_out IS NOT NULL AND ${BIZDAY} BETWEEN ? AND ? GROUP BY o.id, o.name ORDER BY o.name`, [from, to]);
    const open = db.get(`SELECT COUNT(*) AS n FROM attendance a WHERE a.clock_out IS NULL AND ${BIZDAY} BETWEEN ? AND ?`, [from, to]).n;
    res.json({ from, to, byOutlet: rows.map((r) => ({ outlet: r.outlet, hours: r2(r.hours), cost: r2(r.cost), shifts: r.shifts })),
      cost: r2(rows.reduce((n, r) => n + r.cost, 0)), hours: r2(rows.reduce((n, r) => n + r.hours, 0)), stillOpen: open });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
