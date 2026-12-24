'use strict';
// Contracts: issue a part-time or full-time contract or a probation confirmation letter,
// send the staff member a link to sign it on their phone, and keep the signed copy on their
// staff record. Admin only (mounted behind requireAuthAPI + requireAdminAPI in server.js);
// the signing link itself is public and lives in signRouter below.
const express = require('express');
const crypto  = require('crypto');
const router  = express.Router();
const signRouter = express.Router();
const db      = require('../database');
const C       = require('../lib/contract-doc');
const { writeLog } = require('./audit');

function isAdmin(req) { return req.session?.user?.role === 'admin'; }
const who = (req) => req.session?.user?.name || req.session?.user?.username || 'Admin';
const now = () => new Date().toISOString();
const base = (req) => (req.get('x-forwarded-proto') || req.protocol).split(',')[0] + '://' + req.get('host');
const setting = (k, d) => { try { const r = db.get('SELECT value FROM app_settings WHERE key=?', [k]); return r ? JSON.parse(r.value) : d; } catch (e) { return d; } };
const saveSetting = (k, v) => db.run(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, [k, JSON.stringify(v)]);
const templates = () => ({ ...C.DEFAULT_TEMPLATES, ...setting('contract_templates', {}) });
const PREFIX = { parttime: 'PT', fulltime: 'FT', confirmation: 'CL' };
const refOf = (c) => (PREFIX[c.kind] || 'C') + '-' + String(c.created_at || c.sent_at || '').slice(0, 4) + '-' + String(c.id).padStart(4, '0');
const json = (s, d) => { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } };

function staffParticulars(id) {
  const s = db.get('SELECT * FROM staff WHERE id=?', [id]);
  if (!s) return null;
  const nric = db.decryptField(s.nric_full_enc) || '';
  const acct = db.decryptField(s.bank_account_enc) || '';
  return { s, name: s.name, nric, bank: [s.bank_name, acct].filter(Boolean).join(' \u2014 ') };
}
function view(c) {
  return { id: c.id, ref: refOf(c), kind: c.kind || 'parttime', kindName: C.KINDS[c.kind] || 'Contract (older system)', staff_id: c.staff_id, staff_name: c.staff_name, company_name: c.company_name,
    status: c.status, created_at: c.created_at || c.sent_at, sent_by: c.sent_by, signed_at: c.signed_at, sign_name: c.sign_name, voided_at: c.voided_at, void_reason: c.void_reason,
    hasDoc: !!c.doc, token: c.token && c.status === 'sent' ? c.token : null,
    newHire: !c.staff_id && !!c.new_hire, mobile: (json(c.new_hire, {}) || {}).mobile || c.sign_mobile || '' };
}
function record(c) {
  return { doc: json(c.doc, null), ref: refOf(c), issued: c.created_at, employer: json(c.employer_sig, {}),
    signed: c.status === 'signed' ? { name: c.sign_name, image: c.sign_image, at: c.signed_at, ip: c.sign_ip, mobile: c.sign_mobile } : null };
}
async function sendPdf(res, c, inline) {
  const buf = await C.pdf(record(c));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', (inline ? 'inline' : 'attachment') + '; filename="' + refOf(c) + ' ' + String(c.staff_name || '').replace(/[^\w .-]/g, '') + '.pdf"');
  res.send(buf);
}

// ── Employer signature + signatory (stored once, copied onto each document when it's issued) ──
router.get('/signature', (req, res) => {
  try {
    const row = db.get(`SELECT value FROM app_settings WHERE key='employer_signature'`);
    res.json(row ? JSON.parse(row.value) : { image: null, name: '', designation: '' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.put('/signature', (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'Admin only' });
  try {
    saveSetting('employer_signature', {
      image:       (req.body.image || '').toString().slice(0, 2_000_000),
      name:        (req.body.name || '').toString().slice(0, 120),
      designation: (req.body.designation || '').toString().slice(0, 120),
    });
    db.saveDB();
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── What the Contracts page needs ──
router.get('/data', (req, res) => {
  try {
    const staff = db.all(`SELECT id, name, role, staff_type, hourly_rate, monthly_salary FROM staff WHERE is_active=1 ORDER BY name`);
    const companies = db.all(`SELECT id, name, uen, address FROM companies WHERE is_active=1 ORDER BY name`);
    // people from the careers page who are being hired, so a contract can go out before they're added as staff
    let applicants = [];
    try { applicants = db.all(`SELECT id, name, mobile, email, position, emp_type, status FROM job_applications WHERE status IN ('hired','interview','shortlisted')
      ORDER BY CASE status WHEN 'hired' THEN 0 ELSE 1 END, id DESC LIMIT 200`); } catch (e) {}
    res.json({ staff, companies, applicants, kinds: C.KINDS, fields: C.FIELDS });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Full particulars for one staff member (decrypted — admin only)
router.get('/staff/:id', (req, res) => {
  const p = staffParticulars(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  res.json({ id: p.s.id, name: p.name, role: p.s.role, staff_type: p.s.staff_type, hourly_rate: p.s.hourly_rate, monthly_salary: p.s.monthly_salary, nric_full: p.nric, bank_name: p.s.bank_name || '', bank_account: db.decryptField(p.s.bank_account_enc) || '' });
});

// ── Wording ──
router.get('/templates', (req, res) => res.json({ templates: templates(), defaults: C.DEFAULT_TEMPLATES, fields: C.FIELDS, kinds: C.KINDS }));
router.put('/templates/:kind', (req, res) => {
  const kind = req.params.kind; if (!C.KINDS[kind]) return res.status(404).json({ error: 'Unknown document type' });
  const all = setting('contract_templates', {});
  if (kind === 'confirmation') {
    const ps = (req.body.paragraphs || []).map((p) => String(p).slice(0, 4000)).filter((p) => p.trim());
    if (!ps.length) return res.status(400).json({ error: 'Add at least one paragraph.' });
    if (!ps.some((p) => p.trim() === '[terms]')) ps.splice(Math.min(2, ps.length), 0, '[terms]');
    all[kind] = { paragraphs: ps };
  } else {
    const cs = (req.body.clauses || []).map((c) => [String(c[0] || '').slice(0, 120).trim(), String(c[1] || '').slice(0, 6000).trim()]).filter((c) => c[0] && c[1]);
    if (!cs.length) return res.status(400).json({ error: 'Add at least one clause with a heading and wording.' });
    all[kind] = { clauses: cs };
  }
  saveSetting('contract_templates', all); writeLog(who(req), 'contract_wording', 'contract', null, null, { kind });
  res.json({ success: true });
});
router.delete('/templates/:kind', (req, res) => {
  const all = setting('contract_templates', {}); delete all[req.params.kind]; saveSetting('contract_templates', all);
  writeLog(who(req), 'contract_wording_reset', 'contract', null, null, { kind: req.params.kind });
  res.json({ success: true });
});

// ── Issue, list, view, void ──
function prepare(req) {
  const { kind, staff_id, company_id } = req.body; const details = req.body.details || {};
  if (!C.KINDS[kind]) throw Object.assign(new Error('Pick what to issue.'), { status: 400 });
  let p;
  if (staff_id === 'new') { // a new employee who isn't in Punch yet
    const n = req.body.new_hire || {}, t = (v, m) => String(v == null ? '' : v).trim().slice(0, m);
    const nh = { name: t(n.name, 100), nric: t(n.nric, 20).toUpperCase(), mobile: t(n.mobile, 20), email: t(n.email, 120), application_id: +n.application_id || null };
    if (!nh.name) throw Object.assign(new Error('Type the new employee\'s full name.'), { status: 400 });
    if (nh.application_id && !db.get('SELECT id FROM job_applications WHERE id=?', [nh.application_id])) nh.application_id = null;
    p = { s: null, name: nh.name, nric: nh.nric, bank: '', nh };
  } else {
    p = staffParticulars(staff_id); if (!p) throw Object.assign(new Error('Pick the staff member.'), { status: 400 });
  }
  const company = db.get('SELECT id, name, uen, address FROM companies WHERE id=?', [company_id]); if (!company) throw Object.assign(new Error('Pick the employing company.'), { status: 400 });
  const clean = {}; for (const [k] of C.FIELDS[kind]) clean[k] = String(details[k] == null ? '' : details[k]).slice(0, 200).trim();
  const missing = C.FIELDS[kind].filter(([k]) => !clean[k]).map((f) => f[1]);
  const doc = C.build({ kind, details: clean, company, staff: { name: p.name, nric: p.nric, bank: kind === 'confirmation' ? '' : p.bank }, templates: templates() });
  return { kind, p, company, clean, missing, doc };
}
router.post('/preview', async (req, res) => {
  try {
    const x = prepare(req);
    const fake = { id: 0, kind: x.kind, created_at: now(), staff_name: x.p.name, doc: JSON.stringify(x.doc), employer_sig: JSON.stringify(setting('employer_signature', {})), status: 'draft' };
    await sendPdf(res, fake, true);
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
router.post('/', (req, res) => {
  try {
    const x = prepare(req);
    if (x.missing.length) return res.status(400).json({ error: 'Fill in: ' + x.missing.join(', ') + '.' });
    const sig = setting('employer_signature', {});
    if (!sig.image) return res.status(400).json({ error: 'Add the employer signature first (Signature, at the top of this page).' });
    const token = crypto.randomBytes(18).toString('base64url');
    db.run(`INSERT INTO contracts (staff_id, staff_name, company_id, company_name, status, sent_by, sent_at, kind, details, doc, token, created_at, employer_sig, application_id, new_hire)
            VALUES (?,?,?,?, 'sent', ?,?,?,?,?,?,?,?,?,?)`,
      [x.p.s ? x.p.s.id : null, x.p.name, x.company.id, x.company.name, who(req), now(), x.kind, JSON.stringify(x.clean), JSON.stringify(x.doc), token, now(), JSON.stringify(sig),
       x.p.nh ? x.p.nh.application_id : null, x.p.nh ? JSON.stringify(x.p.nh) : null]);
    const c = db.get('SELECT * FROM contracts WHERE token=?', [token]);
    writeLog(who(req), 'contract_issued', 'contract', c.id, x.p.name, { ref: refOf(c), kind: x.kind, company: x.company.name, new_employee: !x.p.s });
    res.json({ success: true, id: c.id, ref: refOf(c), link: base(req) + '/sign/' + token, mobile: x.p.nh ? x.p.nh.mobile : '' });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
router.get('/list', (req, res) => {
  const sid = +req.query.staff;
  const rows = sid ? db.all('SELECT * FROM contracts WHERE staff_id=? ORDER BY id DESC', [sid]) : db.all('SELECT * FROM contracts ORDER BY id DESC LIMIT 500');
  res.json({ contracts: rows.map(view), base: base(req) });
});
router.get('/:id/pdf', async (req, res) => {
  const c = db.get('SELECT * FROM contracts WHERE id=?', [req.params.id]);
  if (!c || !c.doc) return res.status(404).json({ error: 'There is no copy of this one in Punch.' });
  try { await sendPdf(res, c, req.query.download !== '1'); } catch (e) { res.status(500).json({ error: e.message }); }
});
// Once a new employee has been added as staff, put their contract on their staff record
router.post('/:id/link', (req, res) => {
  const c = db.get('SELECT * FROM contracts WHERE id=?', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const st = db.get('SELECT id, name FROM staff WHERE id=?', [+req.body.staff_id]);
  if (!st) return res.status(400).json({ error: 'Pick the staff member.' });
  db.run('UPDATE contracts SET staff_id=? WHERE id=?', [st.id, c.id]);
  writeLog(who(req), 'contract_linked', 'contract', c.id, st.name, { ref: refOf(c), was: c.staff_id || 'new employee' });
  res.json({ success: true });
});
router.post('/:id/void', (req, res) => {
  const c = db.get('SELECT * FROM contracts WHERE id=?', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Not found' });
  if (c.status === 'void') return res.json({ success: true });
  db.run(`UPDATE contracts SET status='void', voided_at=?, void_reason=? WHERE id=?`, [now(), String(req.body.reason || '').slice(0, 300), c.id]);
  writeLog(who(req), 'contract_void', 'contract', c.id, c.staff_name, { ref: refOf(c), was: c.status, reason: req.body.reason || '' });
  res.json({ success: true });
});

// ── Public signing link: /sign/:token ──
const tries = new Map();
function limit(req, res, next) { const k = req.ip, t = Date.now(), a = (tries.get(k) || []).filter((x) => t - x < 600e3); if (a.length > 60) return res.status(429).json({ error: 'Too many tries. Wait a few minutes.' }); a.push(t); tries.set(k, a); next(); }
const byToken = (t) => (/^[\w-]{20,40}$/.test(String(t || '')) ? db.get('SELECT * FROM contracts WHERE token=?', [t]) : null);
signRouter.use(limit);
signRouter.get('/:token', (req, res) => {
  const c = byToken(req.params.token);
  if (!c || !c.doc) return res.status(404).json({ error: 'This link isn’t valid. Ask your manager to send it again.' });
  const r = record(c);
  res.json({ ref: r.ref, status: c.status, doc: r.doc, employer: { name: r.employer.name, designation: r.employer.designation, image: r.employer.image },
    signed: r.signed ? { name: r.signed.name, at: r.signed.at } : null, issued: c.created_at });
});
signRouter.post('/:token', (req, res) => {
  const c = byToken(req.params.token);
  if (!c || !c.doc) return res.status(404).json({ error: 'This link isn’t valid. Ask your manager to send it again.' });
  if (c.status === 'signed') return res.status(409).json({ error: 'This has already been signed.' });
  if (c.status === 'void') return res.status(410).json({ error: 'This document was withdrawn. Ask your manager for the current one.' });
  const name = String(req.body.name || '').trim().slice(0, 120);
  const mobile = String(req.body.mobile || '').replace(/[^\d+ ]/g, '').trim().slice(0, 20);
  const image = String(req.body.signature || '');
  if (!req.body.agree) return res.status(400).json({ error: 'Tick the box to confirm you agree.' });
  if (name.length < 3) return res.status(400).json({ error: 'Type your full name as in your NRIC or pass.' });
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(image) || image.length < 2000 || image.length > 400000) return res.status(400).json({ error: 'Sign in the box with your finger first.' });
  const ip = String(req.get('x-forwarded-for') || req.ip || '').split(',')[0].trim().slice(0, 60);
  db.run(`UPDATE contracts SET status='signed', signed_at=?, sign_name=?, sign_image=?, sign_ip=?, sign_mobile=? WHERE id=? AND status='sent'`, [now(), name, image, ip, mobile || null, c.id]);
  writeLog(name, 'contract_signed', 'contract', c.id, c.staff_name, { ref: refOf(c), ip });
  res.json({ success: true });
});
signRouter.get('/:token/pdf', async (req, res) => {
  const c = byToken(req.params.token);
  if (!c || !c.doc) return res.status(404).send('Not found');
  try { await sendPdf(res, c, req.query.download !== '1'); } catch (e) { res.status(500).send('Could not make the PDF.'); }
});

module.exports = router;
module.exports.signRouter = signRouter;
