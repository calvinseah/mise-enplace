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

router.get('/summary', (req, res) => {
  try {
    const sg = new Date(Date.now() + 8 * 3600e3).toISOString();
    const today = sg.slice(0, 10), month = sg.slice(0, 7);
    const outlets = db.all('SELECT id, name FROM outlets ORDER BY name');
    const per = (where, params) => db.all(
      `SELECT a.outlet_id, COALESCE(SUM(a.total_hours),0) AS hours, COALESCE(SUM(a.total_cost),0) AS cost, COUNT(*) AS shifts
         FROM attendance a WHERE a.clock_out IS NOT NULL AND ${where} GROUP BY a.outlet_id`, params);
    const day = per(`${SGDAY} = ?`, [today]);
    const mtd = per(`strftime('%Y-%m', ${SGDAY}) = ?`, [month]);
    const onShift = db.all(
      `SELECT a.outlet_id, COUNT(*) AS n FROM attendance a
        WHERE a.clock_out IS NULL AND a.clock_in >= ? GROUP BY a.outlet_id`,
      [new Date(Date.now() - 18 * 3600e3).toISOString()]);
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
        monthHours: r2(pick(mtd, o.id).hours), monthCost: r2(pick(mtd, o.id).cost),
      })).filter((o) => o.onShift || o.todayHours || o.monthHours),
      onShift: onShift.reduce((a, r) => a + r.n, 0),
      todayCost: r2(day.reduce((a, r) => a + r.cost, 0)), monthCost: r2(mtd.reduce((a, r) => a + r.cost, 0)),
      monthHours: r2(mtd.reduce((a, r) => a + r.hours, 0)),
      missedThisMonth: missed.length,
      missedRecent: missed.slice(0, 6),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
