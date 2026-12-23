'use strict';
const express = require('express');

function sgDate(iso){ if(!iso) return null; const d = new Date(new Date(iso).getTime() + 8*3600000); return d.toISOString().slice(0,10); }
const PDFDocument = require('pdfkit');
const router = express.Router();
const db = require('../database');

// ── MISE brand PDF helpers (Brand Kit v2) ──────────────────────────────────────
const path = require('path');
const MARK = require('../lib/mark');
const BRAND = { INK:'#3E362E', ACCENT:'#865D36', MUT:'#5C5248', LINE:'#DDD2C5', TINT:'#E7D9C8', CARD:'#F6F1EA', SAND:'#DCCFC0', STOP:'#C0392B' };
const BRAND_FONT_FILES = { r:'PlusJakartaSans-Regular.ttf', m:'PlusJakartaSans-SemiBold.ttf', b:'PlusJakartaSans-Bold.ttf', nura:'Nura-Bold.ttf' };
function brandFonts(doc){ for (const [k,f] of Object.entries(BRAND_FONT_FILES)) { try { doc.registerFont(k, path.join(__dirname, '../fonts/', f)); } catch(e){} } }
function miseMark(doc, x, y, h){ doc.save().translate(x, y).scale(h / MARK.h).path(MARK.d).fill('#fff', 'even-odd'); doc.restore(); }
function miseBand(doc, h){ const pw = doc.page.width; doc.path('M0 0H' + pw + 'V' + (h-24) + 'Q' + pw + ' ' + h + ' ' + (pw-24) + ' ' + h + 'H24Q0 ' + h + ' 0 ' + (h-24) + 'Z').fill(BRAND.INK); }
function BT(doc, s, x, y, w, o){ o = o || {}; const f = o.f || 'r', z = o.s || 9.5, c = o.c || BRAND.INK, a = o.a || 'left', sp = o.sp || 0, tnum = !!o.tnum, lb = o.lb === false ? false : true;
  doc.font(f).fontSize(z).fillColor(c).text(String(s), x, y, { width: w, align: a, characterSpacing: sp, lineGap: 1, lineBreak: lb, features: tnum ? ['tnum'] : undefined }); }

const COMPANY_NAME = 'Mise';
const COMPANY_ADDRESS = '';
const NAVY = '#1A2318';
 const GREEN = '#3D5240';
const LIGHT_GREEN = '#C8D5B9';
const WARM = '#3D5240';
const DARK = '#1A2318';

// ─── PREVIEW payslip data (JSON) ─────────────────────────────────────────────
router.get('/preview', (req, res) => {
  try {
    const data = computePayslip(req.query);
    if (req.query.companyId) {
      const co = db.get('SELECT name, uen FROM companies WHERE id=?', [req.query.companyId]);
      if (co) { data.companyName = co.name; data.companyUen = co.uen; }
    }
    res.json(data);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ─── DOWNLOAD payslip PDF ─────────────────────────────────────────────────────
router.get('/download', (req, res) => {
  try {
    const data = computePayslip(req.query);
    if (req.query.companyId) {
      const co = db.get('SELECT name, uen FROM companies WHERE id=?', [req.query.companyId]);
      if (co) { data.companyName = co.name; data.companyUen = co.uen; }
    }
    const { staffName } = data;
    const safeName = staffName.replace(/[^a-z0-9]/gi, '_');

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}_payslip.pdf"`);

    generatePDF(data, res);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ─── COMPUTE PAYSLIP DATA ─────────────────────────────────────────────────────

// ── SHG contribution calculator ───────────────────────────────────────────────
function getSHGName(race) {
  race = (race || '').toLowerCase();
  if (race === 'chinese') return 'CDAC';
  if (race === 'malay') return 'MBMF';
  if (race === 'indian') return 'SINDA';
  if (race === 'eurasian') return 'ECF';
  return null;
}

function getSHGAmount(race, ow) {
  race = (race || '').toLowerCase();
  // CDAC rates (Chinese) — CPF Board 2026
  if (race === 'chinese') {
    if (ow <= 2000) return 0.50;
    if (ow <= 3500) return 1.00;
    if (ow <= 5000) return 1.50;
    if (ow <= 7500) return 2.00;
    return 3.00;
  }
  // MBMF rates (Malay/Muslim) — MUIS, effective 1 Jun 2016
  if (race === 'malay') {
    if (ow < 1000)  return 3.00;
    if (ow <= 2000) return 4.50;
    if (ow <= 3000) return 6.50;
    if (ow <= 4000) return 15.00;
    if (ow <= 6000) return 19.50;
    if (ow <= 8000) return 22.00;
    if (ow <= 10000) return 24.00;
    return 26.00;
  }
  // SINDA rates (Indian) — CPF Board 2026
  if (race === 'indian') {
    if (ow <= 1000) return 1.00;
    if (ow <= 1500) return 3.00;
    if (ow <= 2500) return 5.00;
    if (ow <= 4500) return 7.00;
    if (ow <= 7500) return 9.00;
    if (ow <= 10000) return 12.00;
    if (ow <= 15000) return 18.00;
    return 30.00;
  }
  // ECF rates (Eurasian) — CPF Board 2026
  if (race === 'eurasian') {
    if (ow <= 1000) return 2.00;
    if (ow <= 1500) return 4.00;
    if (ow <= 2500) return 6.00;
    if (ow <= 4000) return 9.00;
    if (ow <= 7000) return 12.00;
    if (ow <= 10000) return 16.00;
    return 20.00;
  }
  return 0;
}

function computeExtras(staff, grossPay, cpf) {
  const cpfExempt = !!staff.cpf_exempt;
  const sdlAmount = Math.min(11.25, Math.max(2, Math.round(grossPay * 0.0025 * 100) / 100));
  const shgName   = !cpfExempt ? getSHGName(staff.race) : null;
  const shgAmount = (!cpfExempt && shgName) ? getSHGAmount(staff.race, grossPay) : 0;
  const effectiveCPF = cpfExempt
    ? { empCPF: 0, erCPF: 0, employee: 0, employer: 0, total: 0, eligible: false }
    : cpf
      ? { ...cpf, employee: cpf.empCPF || 0, employer: cpf.erCPF || 0 }
      : { empCPF: 0, erCPF: 0, employee: 0, employer: 0, total: 0, eligible: false };
  const netPay = Math.round((grossPay - (effectiveCPF.empCPF || effectiveCPF.employee || 0) - shgAmount) * 100) / 100;
  return { cpfExempt, sdlAmount, shgName, shgAmount, effectiveCPF, netPay };
}

function computePayslip({ staffId, from, to }) {
  if (!staffId || !from || !to) throw new Error('staffId, from, and to required');

  const staff = db.get(`SELECT * FROM staff WHERE id = ?`, [staffId]);
  if (!staff) throw new Error('Staff not found');

  const records = db.all(
    `SELECT a.*, ph.name as holiday_name, o.name as outlet_name
     FROM attendance a
     LEFT JOIN public_holidays ph ON substr(a.clock_in, 1, 10) = ph.date
     LEFT JOIN outlets o ON a.outlet_id = o.id
     WHERE a.staff_id = ? AND substr(a.clock_in,1,10) >= ? AND substr(a.clock_in,1,10) <= ?
       AND a.clock_out IS NOT NULL
     ORDER BY a.clock_in`,
    [staffId, from, to]
  );

  // Collect distinct outlets worked
  const outletSet = new Set(records.map(r => r.outlet_name).filter(Boolean));
  const outlets = [...outletSet].join(', ') || null;

  const { computeShiftCost, computeCPF } = require('../database');

  if (staff.staff_type === 'parttime') {
    return computeParttimePayslip(staff, records, from, to, computeShiftCost, computeCPF, outlets);
  } else {
    return computeFulltimePayslip(staff, records, from, to, computeShiftCost, computeCPF, outlets);
  }
}

function computeParttimePayslip(staff, records, from, to, computeShiftCost, computeCPF, outlets) {
  const regularShifts = [];
  const phShifts = [];
  let totalHours = 0;
  let grossPay = 0;

  for (const r of records) {
    const hours = r.total_hours || 0;
    const isPH = r.is_public_holiday === 1;
    const { cost, rate } = computeShiftCost(staff, hours, isPH, sgDate(r.clock_in));
    totalHours += hours;
    grossPay += cost;

    const shift = {
      id: r.id,
      date: sgDate(r.clock_in),
      clockIn: r.clock_in,
      clockOut: r.clock_out,
      breakMinutes: r.break_minutes,
      hours,
      rate,
      amount: cost,
      isAmended: r.is_amended,
      notes: r.notes
    };

    if (isPH) {
      shift.holidayName = r.holiday_name || 'Public Holiday';
      phShifts.push(shift);
    } else {
      regularShifts.push(shift);
    }
  }

  grossPay = Math.round(grossPay * 100) / 100;

  // CPF — only if gross > $50
  let cpf = null;
  if (grossPay > 50) {
    cpf = computeCPF(staff, grossPay, to);
  }

  const extras = computeExtras(staff, grossPay, cpf);
  return {
    staff_type: 'parttime',
    staffId: staff.id,
    staffName: staff.name,
    role: staff.role,
    nricLast4: staff.nric_last4,
    prStatus: staff.pr_status,
    from, to,
    regularShifts,
    phShifts,
    totalHours: Math.round(totalHours * 100) / 100,
    grossPay,
    cpf: extras.effectiveCPF,
    employeeCPF: extras.effectiveCPF.empCPF || extras.effectiveCPF.employee || 0,
    employerCPF: extras.effectiveCPF.erCPF || extras.effectiveCPF.employer || 0,
    netPay: extras.netPay,
    sdlAmount: extras.sdlAmount,
    shgName: extras.shgName,
    shgAmount: extras.shgAmount,
    cpfExempt: extras.cpfExempt,
    hourlyRate: staff.hourly_rate
  };
}

function computeFulltimePayslip(staff, records, from, to, computeShiftCost, computeCPF, outlets) {
  // A monthly salary covers the whole period — use the rate in effect at period end.
  const salary = (db.effectiveRate(staff, to).monthly_salary) || 0;
  const isHighEarner = salary > 2600;
  const hourlyEquiv = salary / 26 / 8;

  const shifts = [];
  let totalHours = 0;
  let otHours = 0;
  let phShifts = [];
  let otPay = 0;

  for (const r of records) {
    const hours = r.total_hours || 0;
    const isPH = r.is_public_holiday === 1;
    const { cost, otHours: ot } = computeShiftCost(staff, hours, isPH, sgDate(r.clock_in));
    totalHours += hours;
    if (ot) otHours += ot;

    const shift = {
      id: r.id,
      date: sgDate(r.clock_in),
      clockIn: r.clock_in,
      clockOut: r.clock_out,
      breakMinutes: r.break_minutes,
      hours,
      isPH,
      holidayName: r.holiday_name,
      isAmended: r.is_amended,
      notes: r.notes
    };
    shifts.push(shift);
    if (isPH) phShifts.push(shift);
  }

  let grossPay;
  if (isHighEarner) {
    grossPay = salary;
    otPay = 0;
  } else {
    // Base + OT
    const regularHoursAll = Math.max(0, totalHours - otHours);
    otPay = Math.round(otHours * hourlyEquiv * 1.5 * 100) / 100;
    grossPay = Math.round((salary + otPay) * 100) / 100;
  }

  const rawCpf = computeCPF(staff, grossPay, to);
  const extras = computeExtras(staff, grossPay, rawCpf);

  return {
    staff_type: 'fulltime',
    staffId: staff.id,
    staffName: staff.name,
    role: staff.role,
    nricLast4: staff.nric_last4,
    prStatus: staff.pr_status,
    from, to,
    salary,
    isHighEarner,
    hourlyEquiv: Math.round(hourlyEquiv * 100) / 100,
    shifts,
    phShifts,
    totalHours: Math.round(totalHours * 100) / 100,
    otHours: Math.round(otHours * 100) / 100,
    otPay,
    grossPay,
    cpf: extras.effectiveCPF,
    employeeCPF: extras.effectiveCPF.empCPF || extras.effectiveCPF.employee || 0,
    employerCPF: extras.effectiveCPF.erCPF || extras.effectiveCPF.employer || 0,
    netPay: extras.netPay,
    sdlAmount: extras.sdlAmount,
    shgName: extras.shgName,
    shgAmount: extras.shgAmount,
    cpfExempt: extras.cpfExempt,
    daysPresent: new Set(shifts.map(s => s.date)).size
  };
}

// ─── PDF GENERATION ───────────────────────────────────────────────────────────
function fmtMoney(n) {
  if (n == null) return '—';
  return '$' + Number(n).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtDate(d) {
  if (!d) return '—';
  const dt = new Date(d);
  return dt.toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric' });
}

function generatePDF(data, stream) {
  const doc = new PDFDocument({ margin: 0, size: 'A4', autoFirstPage: true });
  brandFonts(doc);
  doc.pipe(stream);

  const { INK, ACCENT, MUT, LINE, TINT, CARD, SAND, STOP } = BRAND;
  const PW = doc.page.width;
  const PH = doc.page.height;
  const ML = 45, MR = 45;
  const CW = PW - ML - MR;
  const R  = PW - MR;

  // ── Header band ──
  const coName = data.companyName || 'Mise';
  miseBand(doc, 96);
  miseMark(doc, ML, 28, 34);
  BT(doc, 'PUNCH', ML + 62, 39, 200, { f:'nura', s:20, c:'#fff', sp:1.2 });
  BT(doc, 'PAYSLIP', R - 260, 28, 260, { f:'b', s:8.5, c:SAND, a:'right', sp:1 });
  BT(doc, coName, R - 260, 41, 260, { f:'b', s:13, c:'#fff', a:'right' });
  if (data.companyUen && data.companyUen !== 'TBC') {
    BT(doc, 'UEN ' + data.companyUen, R - 260, 60, 260, { f:'r', s:8, c:SAND, a:'right' });
  }

  // ── Info grid ──
  let y = 116;
  const c1 = ML, c2 = ML + CW * 0.33, c3 = ML + CW * 0.62;
  function cell(label, value, x, cy, w) {
    BT(doc, String(label).toUpperCase(), x, cy, w, { f:'b', s:7, c:MUT, sp:0.5 });
    BT(doc, value || '\u2014', x, cy + 10, w, { f:'m', s:9.5, c:INK });
  }

  cell('Employee', data.staffName, c1, y, CW * 0.6);
  cell('Pay period', fmtDate(data.from) + ' \u2013 ' + fmtDate(data.to), c3, y, CW * 0.38);
  y += 30;
  cell('Role', (data.role || '') + ' \u00b7 ' + (data.staff_type === 'fulltime' ? 'Full-time' : 'Part-time'), c1, y, CW * 0.33);
  cell('Generated', new Date().toLocaleDateString('en-SG', { day:'2-digit', month:'short', year:'numeric' }), c3, y, CW * 0.38);
  y += 30;
  if (data.nricLast4) cell('NRIC', '****' + data.nricLast4, c1, y, CW * 0.33);
  if (data.outlets)   cell('Outlet', data.outlets, c2, y, CW * 0.3);
  y += 26;

  doc.moveTo(ML, y).lineTo(R, y).lineWidth(1).strokeColor(LINE).stroke();
  y += 14;

  // ── Section header ──
  function sec(label, cy) {
    BT(doc, String(label).toUpperCase(), ML, cy, CW, { f:'b', s:7.5, c:ACCENT, sp:0.9 });
    doc.moveTo(ML, cy + 12).lineTo(R, cy + 12).lineWidth(0.8).strokeColor(LINE).stroke();
    return cy + 20;
  }

  // ── Line row ──
  function row(label, value, cy, o) {
    o = o || {};
    const col = o.net ? ACCENT : o.stop ? STOP : o.mut ? MUT : INK;
    const f   = (o.bold || o.net) ? 'b' : 'r';
    const s   = o.net ? 10.5 : 9.5;
    if (o.net) doc.roundedRect(ML, cy - 4, CW, 20, 6).fill(TINT);
    BT(doc, label, ML + (o.net ? 8 : 6), cy, CW * 0.7, { f, s, c: col });
    BT(doc, value, 0, cy, R - 6, { f, s, c: col, a:'right', tnum:true });
    return cy + (o.net ? 22 : 17);
  }

  // ── EARNINGS ──
  y = sec('Earnings', y);

  if (data.staff_type === 'parttime') {
    const reg = data.regularShifts || [];
    const ph  = data.phShifts || [];
    if (reg.length > 0) {
      const regHrs = reg.reduce((s,r) => s + (r.hours||0), 0);
      y = row('Regular hours (' + regHrs.toFixed(1) + ' hrs \u00d7 $' + (data.hourlyRate||0).toFixed(2) + '/hr)',
              '$' + reg.reduce((s,r) => s + (r.amount||0), 0).toFixed(2), y);
    }
    ph.forEach(s => {
      y = row('Public holiday \u2013 ' + fmtDate(s.date) + ' (' + (s.hours||0).toFixed(1) + ' hrs \u00d7 1.5\u00d7)',
              '+$' + Number(s.cost||0).toLocaleString('en-SG',{minimumFractionDigits:2,maximumFractionDigits:2}), y);
    });
  } else {
    y = row('Base Salary', fmtMoney(data.salary), y);
    y = row('Overtime (' + (data.otHours||0).toFixed(1) + ' hrs @ 1.5\u00d7)', (data.otPay||0) > 0 ? '+' + fmtMoney(data.otPay) : '$0.00', y, { mut: (data.otPay||0) === 0 });
    if ((data.phShifts||[]).length > 0) {
      y = row('Public Holiday shifts (' + data.phShifts.length + ')', 'Included', y, { mut: true });
    }
  }

  doc.moveTo(ML, y).lineTo(R, y).lineWidth(0.5).strokeColor(LINE).stroke();
  y += 7;
  y = row('Gross Pay', fmtMoney(data.grossPay), y, { bold: true });
  y += 9;

  // ── DEDUCTIONS ──
  y = sec('Deductions', y);

  const empCPF = data.employeeCPF || 0;
  if (data.cpfExempt) {
    y = row('CPF Exempt', '\u2014', y, { mut: true });
  } else if (empCPF > 0) {
    const rate = (data.cpf || {}).rates?.employee_rate || '';
    y = row('Employee CPF' + (rate ? ' (' + rate + '%)' : ''), '\u2013' + fmtMoney(empCPF), y, { stop: true });
  }
  if ((data.shgAmount||0) > 0 && data.shgName) {
    y = row(data.shgName, '\u2013' + fmtMoney(data.shgAmount), y, { stop: true });
  }

  y += 6;
  y = row('Net Pay (Take-Home)', fmtMoney(data.netPay), y, { net: true });
  y += 11;

  // ── EMPLOYER CONTRIBUTIONS ──
  const empCPFer = data.employerCPF || 0;
  const sdl = data.sdlAmount || 0;
  if (empCPFer > 0 || sdl > 0) {
    y = sec('Employer contributions (for records)', y);
    if (empCPFer > 0) {
      const erRate = (data.cpf||{}).rates?.employer_rate || '';
      y = row('Employer CPF' + (erRate ? ' (' + erRate + '%)' : ''), fmtMoney(empCPFer), y, { mut: true });
    }
    if (sdl > 0) {
      y = row('SDL \u2014 Skills Development Levy', fmtMoney(sdl), y, { mut: true });
    }
    BT(doc, '* Employer contributions are for records only and not deducted from staff pay.', ML, y + 5, CW, { f:'r', s:7, c:MUT });
    y += 18;
  }

  // ── FOOTER ──
  const footerY = PH - 30;
  doc.moveTo(ML, footerY).lineTo(R, footerY).lineWidth(0.8).strokeColor(LINE).stroke();
  BT(doc, 'This is a computer-generated payslip \u00b7 Not a tax document', ML, footerY + 6, CW, { f:'r', s:7.5, c:MUT, a:'center', lb:false });

  doc.end();
}

module.exports = router;
