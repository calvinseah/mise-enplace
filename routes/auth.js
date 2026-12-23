'use strict';
const express = require('express');
const bcrypt  = require('bcryptjs');
const router  = express.Router();
const db      = require('../database');

// ── Login ─────────────────────────────────────────────────────────────────────
const sso = require('../mise-sso');
// An email for the MISE sign-in: blank is allowed (that login then only signs in here); false means it's not an email.
const cleanEmail = (v) => { const e = String(v || '').trim().toLowerCase(); if (!e) return null; return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : false; };

router.post('/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  try {
    const user = db.get(`SELECT * FROM users WHERE username=? AND is_active=1`, [username.trim().toLowerCase()]);
    if (!user) return res.status(401).json({ error: 'Incorrect username or password' });

    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(401).json({ error: 'Incorrect username or password' });

    // A login with an email in Think's master list needs the Punch tick there.
    if (user.email && !(await sso.allowed('punch', user.email))) return res.status(403).json({ error: 'Your login doesn’t include MISE Punch. Ask the owner to tick it in Think › Team & access.' });
    req.session.user = { ...sessionUserFor(user), email: user.email || undefined };
    res.json({ success: true, role: user.role, name: user.name || user.username });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// The session for a login: used by the sign-in above and by the MISE sign-in pass (server.js).
function sessionUserFor(user) {
    // Get assigned outlets for managers
    let outlets = [];
    if (user.role === 'manager') {
      outlets = db.all(
        `SELECT o.id, o.name FROM user_outlets uo JOIN outlets o ON uo.outlet_id=o.id WHERE uo.user_id=?`,
        [user.id]
      );
    }

    // Link this login to its staff record for the self-edit control. Prefer the
    // stored users.staff_id; fall back to a name match so the block still applies
    // before the link has been backfilled.
    let staffId = user.staff_id || null;
    if (!staffId && user.role !== 'admin') {
      const st = db.get(`SELECT id FROM staff WHERE lower(trim(name))=lower(trim(?))`, [user.name || user.username || '']);
      staffId = st ? st.id : null;
    }

    return {
      id:       user.id,
      username: user.username,
      name:     user.name || user.username,
      role:     user.role,
      staff_id: staffId,
      outlets:  outlets.map(o => o.id),
      outletNames: outlets.map(o => o.name),
    };
}

// ── Logout ────────────────────────────────────────────────────────────────────
router.post('/logout', (req, res) => {
  sso.clear(req, res); // signing out here signs out of every MISE app
  req.session.destroy(() => res.json({ success: true }));
});

// ── MISE sign-in: whether it's on, for the button on the sign-in page ────────
router.get('/sso', (req, res) => res.json({ on: sso.on(), login: sso.LOGIN }));

// ── Status ────────────────────────────────────────────────────────────────────
router.get('/status', (req, res) => {
  const u = req.session?.user;
  res.json({ loggedIn: !!u, role: u?.role, name: u?.name, username: u?.username, outlets: u?.outlets || [] });
});

// ── User management (admin only) ──────────────────────────────────────────────
router.get('/users', (req, res) => {
  try {
    const users = db.all(`SELECT id, username, email, plain_password, role, name, staff_id, is_active, created_at FROM users ORDER BY role, username`);
    const withOutlets = users.map(u => {
      const outlets = db.all(
        `SELECT o.id, o.name FROM user_outlets uo JOIN outlets o ON uo.outlet_id=o.id WHERE uo.user_id=?`,
        [u.id]
      );
      // Show which staff record this login is linked to (self-edit control).
      const linked = u.staff_id ? db.get(`SELECT name FROM staff WHERE id=?`, [u.staff_id]) : null;
      return { ...u, outlets, linked_staff_name: linked ? linked.name : null };
    });
    res.json(withOutlets);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/users', async (req, res) => {
  const { username, password, role, name, outlet_ids, staff_id } = req.body;
  const email = cleanEmail(req.body.email);
  if (email === false) return res.status(400).json({ error: 'That email doesn’t look right.' });
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  if (!['admin','manager'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
  try {
    const existing = db.get(`SELECT id FROM users WHERE username=?`, [username.trim().toLowerCase()]);
    if (existing) return res.status(400).json({ error: 'Username already exists' });

    const hashed = await bcrypt.hash(password, 10);
    db.run(
      `INSERT INTO users (username, email, password, plain_password, role, name, staff_id, is_active, created_at) VALUES (?,?,?,?,?,?,?,1,?)`,
      [username.trim().toLowerCase(), email, hashed, password, role, name || username, staff_id || null, new Date().toISOString()]
    );
    const newUser = db.get(`SELECT id FROM users WHERE username=?`, [username.trim().toLowerCase()]);

    if (role === 'manager' && outlet_ids?.length) {
      for (const oid of outlet_ids) {
        db.run(`INSERT OR IGNORE INTO user_outlets (user_id, outlet_id) VALUES (?,?)`, [newUser.id, oid]);
      }
    }
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.put('/users/:id', async (req, res) => {
  const { name, role, password, is_active, outlet_ids, staff_id } = req.body;
  try {
    const user = db.get(`SELECT * FROM users WHERE id=?`, [req.params.id]);
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Prevent demoting last admin
    if (role && role !== 'admin' && user.role === 'admin') {
      const adminCount = db.get(`SELECT COUNT(*) as cnt FROM users WHERE role='admin' AND is_active=1`);
      if (adminCount.cnt <= 1) return res.status(400).json({ error: 'Cannot remove the last admin account' });
    }

    if (req.body.email !== undefined) {
      const email = cleanEmail(req.body.email);
      if (email === false) return res.status(400).json({ error: 'That email doesn’t look right.' });
      db.run(`UPDATE users SET email=? WHERE id=?`, [email, req.params.id]);
    }
    if (name !== undefined)      db.run(`UPDATE users SET name=? WHERE id=?`,      [name, req.params.id]);
    if (role !== undefined)      db.run(`UPDATE users SET role=? WHERE id=?`,      [role, req.params.id]);
    if (is_active !== undefined) db.run(`UPDATE users SET is_active=? WHERE id=?`, [is_active ? 1 : 0, req.params.id]);
    if (staff_id !== undefined)  db.run(`UPDATE users SET staff_id=? WHERE id=?`, [staff_id || null, req.params.id]);
    if (password) {
      const hashed = await bcrypt.hash(password, 10);
      db.run(`UPDATE users SET password=?, plain_password=? WHERE id=?`, [hashed, password, req.params.id]);
    }

    if (outlet_ids !== undefined) {
      db.run(`DELETE FROM user_outlets WHERE user_id=?`, [req.params.id]);
      for (const oid of (outlet_ids || [])) {
        db.run(`INSERT OR IGNORE INTO user_outlets (user_id, outlet_id) VALUES (?,?)`, [req.params.id, oid]);
      }
    }
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.delete('/users/:id', (req, res) => {
  try {
    const user = db.get(`SELECT role FROM users WHERE id=?`, [req.params.id]);
    if (!user) return res.status(404).json({ error: 'Not found' });
    if (user.role === 'admin') {
      const cnt = db.get(`SELECT COUNT(*) as cnt FROM users WHERE role='admin' AND is_active=1`);
      if (cnt.cnt <= 1) return res.status(400).json({ error: 'Cannot delete the last admin' });
    }
    db.run(`UPDATE users SET is_active=0 WHERE id=?`, [req.params.id]);
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
module.exports.sessionUserFor = sessionUserFor;
