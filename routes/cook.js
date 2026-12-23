'use strict';
// Read-only feed for MISE Cook (cook.hellomise.ai): the recipe book, staff names, and a PIN check
// so staff can open Cook with their Punch PIN. Only answers MISE Cook (see mise-sso.js).
// The PIN check uses the same lockout as clocking in. Nothing else here changes anything.
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../database');
const sso = require('../mise-sso');

const router = express.Router();
router.use((req, res, next) => {
  if (!sso.fromApp(req, 'cook')) return res.status(403).json({ error: 'MISE Cook only.' });
  res.set('Cache-Control', 'no-store'); next();
});
const list = (v) => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };

router.get('/recipes', (req, res) => {
  try {
    const out = new Map(db.all('SELECT id, name FROM outlets').map((o) => [o.id, o.name]));
    const recipes = db.all('SELECT * FROM recipes ORDER BY id').map((r) => ({
      id: r.id, name: r.name, category: r.category, description: r.description || '', notes: r.notes || '', allergens: list(r.allergens), is_shared: !!r.is_shared,
      outlets: db.all('SELECT outlet_id FROM recipe_outlets WHERE recipe_id=?', [r.id]).map((o) => out.get(o.outlet_id)).filter(Boolean),
      ingredients: db.all('SELECT name, amount, unit FROM recipe_ingredients WHERE recipe_id=? ORDER BY sort_order, id', [r.id]),
      steps: db.all('SELECT title, content, timer_seconds FROM recipe_steps WHERE recipe_id=? ORDER BY sort_order, id', [r.id]),
    }));
    res.json({ recipes });
  } catch (e) { console.error('cook recipes', e.message); res.status(500).json({ error: 'Punch couldn’t read the recipe book.' }); }
});
router.get('/staff', (req, res) => {
  try { res.json({ staff: db.all('SELECT id, name FROM staff WHERE is_active=1 AND pin IS NOT NULL AND pin_active=1 ORDER BY name') }); }
  catch (e) { res.status(500).json({ error: 'Punch couldn’t read the staff list.' }); }
});
router.post('/pin', async (req, res) => {
  const id = Number(req.body && req.body.id), pin = String((req.body && req.body.pin) || '');
  if (!Number.isInteger(id) || !/^\d{4}$/.test(pin)) return res.status(400).json({ error: 'Enter your 4-digit PIN.' });
  try {
    const lock = db.get('SELECT * FROM pin_lockouts WHERE staff_id=?', [id]);
    if (lock && lock.locked_until && new Date(lock.locked_until) > new Date()) return res.status(429).json({ error: 'Too many wrong PINs. Try again in 5 minutes.' });
    const s = db.get('SELECT id, name, pin, pin_active FROM staff WHERE id=? AND is_active=1', [id]);
    if (!s || !s.pin || !s.pin_active) return res.status(403).json({ error: 'Your PIN isn’t switched on. Ask your manager.' });
    if (!(await bcrypt.compare(pin, s.pin))) {
      const n = ((lock && lock.attempts) || 0) + 1, until = n >= 3 ? new Date(Date.now() + 5 * 60000).toISOString() : null;
      db.run('INSERT INTO pin_lockouts (staff_id, attempts, locked_until) VALUES (?,?,?) ON CONFLICT(staff_id) DO UPDATE SET attempts=?, locked_until=?', [id, n, until, n, until]);
      return res.status(401).json({ error: until ? 'Too many wrong PINs. Try again in 5 minutes.' : 'That PIN isn’t right.' });
    }
    db.run('DELETE FROM pin_lockouts WHERE staff_id=?', [id]);
    res.json({ id: s.id, name: s.name });
  } catch (e) { console.error('cook pin', e.message); res.status(500).json({ error: 'Punch couldn’t check that PIN.' }); }
});
module.exports = router;
