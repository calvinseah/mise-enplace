'use strict';
const express    = require('express');
const PDFDocument = require('pdfkit');
const XLSX       = require('xlsx');
const router     = express.Router();
const db         = require('../database');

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

// ── Helper: compute payroll for all staff in a period ──────────────────────────
function computeAllPayroll(from, to, outletId, staffId) {
  const staff = db.all(`SELECT * FROM staff WHERE is_active=1`);
  const { computeShiftCost, computeCPF, computeSHG, computeSDL, decryptField } = db;
  const results = [];

  // staffId may be a single id or a comma-separated list ("3,7,9"). Empty = all staff.
  const idSet = staffId
    ? new Set(String(staffId).split(',').map(s => s.trim()).filter(Boolean))
    : null;

  for (const s of staff) {
    if (idSet && !idSet.has(String(s.id))) continue;
    let sql = `SELECT * FROM attendance WHERE staff_id=? AND date(clock_in,'+8 hours')>=? AND date(clock_in,'+8 hours')<=? AND clock_out IS NOT NULL`;
    const params = [s.id, from, to];
    if (outletId) { sql += ` AND outlet_id=?`; params.push(outletId); }
    const records = db.all(sql, params);
    // Salaried full-timers are paid their monthly salary whether or not they clock in.
    // Include them even with no attendance — but only in the all-outlets view, so the
    // salary isn't attributed to a single outlet they may not have worked at.
    const includeSalaried = s.staff_type === 'fulltime' && (s.monthly_salary || 0) > 0 && !outletId;
    if (!records.length && !includeSalaried) continue;

    let totalHours = 0, grossPay = 0, regularHours = 0, otHours = 0, phHours = 0;

    // Rate in effect at period end (for salaried full-timers, whose monthly salary
    // covers the whole month regardless of per-shift dates).
    const sgd       = (iso) => new Date(new Date(iso).getTime() + 8*3600000).toISOString().slice(0,10);
    const endRate   = db.effectiveRate(s, to);
    const endSalary = endRate.monthly_salary || 0;

    for (const r of records) {
      const hrs = r.total_hours || 0;
      totalHours += hrs;
      if (r.is_public_holiday) phHours += hrs;

      // Pay each shift at the rate in effect on that shift's date.
      const sr   = db.effectiveRate(s, sgd(r.clock_in));
      const type = sr.staff_type || s.staff_type;

      if (type === 'parttime') {
        const rate = sr.hourly_rate || 0;
        grossPay += r.is_public_holiday ? hrs * rate * 1.5 : hrs * rate;
        regularHours += r.is_public_holiday ? 0 : hrs;
      } else {
        const salary = sr.monthly_salary || 0;
        const heq    = salary / 26 / 8;
        if (salary > 2600) {
          grossPay = endSalary;  // salaried: flat monthly salary as at period end
          regularHours += hrs;
        } else {
          const reg = Math.min(hrs, 8), ot = Math.max(0, hrs - 8);
          grossPay += reg * heq + ot * heq * 1.5;
          regularHours += reg; otHours += ot;
        }
      }
    }

    if (!records.length) grossPay = endSalary;  // salaried FT with no clock-ins this period
    grossPay = Math.round(grossPay * 100) / 100;
    const exempt = !!s.cpf_exempt;
    const cpf = (!exempt && grossPay > 50) ? computeCPF(s, grossPay, to) : null;
    const shg = computeSHG(s, grossPay);          // applies regardless of CPF exemption
    const sdl = computeSDL(grossPay); // SDL is payable on all employees, regardless of CPF exemption
    const empCPF = cpf ? cpf.empCPF : 0;
    const netPay = Math.round((grossPay - empCPF - shg.total) * 100) / 100;

    results.push({
      id:           s.id,
      name:         s.name,
      role:         s.role,
      staff_type:   s.staff_type,
      nric_last4:   s.nric_last4 || '',
      shifts:       records.length,
      totalHours:   Math.round(totalHours * 100) / 100,
      regularHours: Math.round(regularHours * 100) / 100,
      otHours:      Math.round(otHours * 100) / 100,
      phHours:      Math.round(phHours * 100) / 100,
      grossPay,
      empCPF,
      erCPF:        cpf ? cpf.erCPF : 0,
      shgTotal:     shg.total,
      shgBreakdown: shg,
      sdl,
      cpfExempt:    exempt,
      netPay,
      hasCPF:       !!cpf,
    });
  }

  return results;
}

// Staff detail with punch cards
router.get('/detail/:staffId', (req, res) => {
  const { from, to } = req.query;
  if (!from || !to) return res.status(400).json({ error: 'from and to required' });
  const s = db.get('SELECT * FROM staff WHERE id=?', [req.params.staffId]);
  if (!s) return res.status(404).json({ error: 'Staff not found' });
  const records = db.all(
    `SELECT a.*, o.name as outlet_name FROM attendance a
     LEFT JOIN outlets o ON a.outlet_id=o.id
     WHERE a.staff_id=? AND date(a.clock_in,'+8 hours')>=? AND date(a.clock_in,'+8 hours')<=?
     ORDER BY a.clock_in`,
    [req.params.staffId, from, to]
  );
  // Outlet summary
  const outletMap = {};
  records.forEach(r => {
    const k = r.outlet_id || 0;
    if (!outletMap[k]) outletMap[k] = { name: r.outlet_name||'Unknown', shifts:0, hours:0, cost:0 };
    outletMap[k].shifts++;
    outletMap[k].hours += r.total_hours||0;
    outletMap[k].cost += r.total_cost||0;
  });
  res.json({ records, outletSummary: Object.values(outletMap) });
});

// ── JSON preview ───────────────────────────────────────────────────────────────
router.get('/summary', (req, res) => {
  const { from, to } = req.query;
  const outletId = req.query.outlet_id || req.query.outletId;
  const staffId  = req.query.staff_id  || req.query.staffId;
  if (!from || !to) return res.status(400).json({ error: 'from and to required' });
  try {
    const rows = computeAllPayroll(from, to, outletId, staffId);
    const totals = rows.reduce((acc, r) => ({
      totalHours: acc.totalHours + r.totalHours,
      grossPay:   acc.grossPay  + r.grossPay,
      empCPF:     acc.empCPF    + r.empCPF,
      erCPF:      acc.erCPF     + r.erCPF,
      shg:        acc.shg       + r.shgTotal,
      sdl:        acc.sdl       + r.sdl,
      netPay:     acc.netPay    + r.netPay,
    }), { totalHours: 0, grossPay: 0, empCPF: 0, erCPF: 0, shg: 0, sdl: 0, netPay: 0 });
    Object.keys(totals).forEach(k => totals[k] = Math.round(totals[k] * 100) / 100);
    res.json({ rows, totals, from, to });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Excel export ───────────────────────────────────────────────────────────────
router.get('/export/excel', (req, res) => {
  const { from, to } = req.query;
  const outletId  = req.query.outlet_id  || req.query.outletId;
  const companyId = req.query.company_id || req.query.companyId;
  const staffId   = req.query.staff_id   || req.query.staffId;
  if (!from || !to) return res.status(400).json({ error: 'from and to required' });
  try {
    const rows = computeAllPayroll(from, to, outletId, staffId);
    const wb   = XLSX.utils.book_new();

    // Main payroll sheet
    const headers = [
      'Name','Role','Type','NRIC Last 4','Shifts','Total Hours',
      'Regular Hours','OT Hours','PH Hours',
      'Gross Pay ($)','Employee CPF ($)','SHG ($)','Net Pay ($)','Employer CPF ($)','SDL ($)'
    ];
    const data = rows.map(r => [
      r.name, r.role,
      r.staff_type === 'fulltime' ? 'Full-time' : 'Part-time',
      r.nric_last4,
      r.shifts, r.totalHours, r.regularHours, r.otHours, r.phHours,
      r.grossPay, r.empCPF, r.shgTotal, r.netPay, r.erCPF, r.sdl,
    ]);

    // Totals row
    const totals = rows.reduce((a, r) => ({
      hrs: a.hrs + r.totalHours, gross: a.gross + r.grossPay,
      emp: a.emp + r.empCPF, shg: a.shg + r.shgTotal,
      net: a.net + r.netPay, er: a.er + r.erCPF, sdl: a.sdl + r.sdl
    }), { hrs:0, gross:0, emp:0, shg:0, net:0, er:0, sdl:0 });

    data.push([]);
    data.push(['TOTAL','','','','',
      Math.round(totals.hrs*100)/100,'','','',
      Math.round(totals.gross*100)/100,
      Math.round(totals.emp*100)/100,
      Math.round(totals.shg*100)/100,
      Math.round(totals.net*100)/100,
      Math.round(totals.er*100)/100,
      Math.round(totals.sdl*100)/100,
    ]);

    const ws = XLSX.utils.aoa_to_sheet([headers, ...data]);
    ws['!cols'] = headers.map((h,i) => ({ wch: i === 0 ? 24 : 14 }));

    // Style header row bold (basic)
    const range = XLSX.utils.decode_range(ws['!ref']);
    for (let C = range.s.c; C <= range.e.c; C++) {
      const cell = ws[XLSX.utils.encode_cell({ r: 0, c: C })];
      if (cell) cell.s = { font: { bold: true }, fill: { fgColor: { rgb: '3D5240' } } };
    }

    XLSX.utils.book_append_sheet(wb, ws, 'Payroll Summary');

    // Meta sheet
    const metaWs = XLSX.utils.aoa_to_sheet([
      ['Payroll Summary'],
      ['Pay Period', `${from} to ${to}`],
      ['Generated', new Date().toLocaleString('en-SG')],
      ['Staff count', rows.length],
      [''],
      ['Note: Employer CPF is for company records only — not deducted from staff pay.'],
      ['This is a computer-generated document. Not a tax document.'],
    ]);
    XLSX.utils.book_append_sheet(wb, metaWs, 'Info');

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="mise_payroll_${from}_${to}.xlsx"`);
    res.send(buf);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── PDF export ─────────────────────────────────────────────────────────────────
router.get('/export/pdf', (req, res) => {
  const { from, to } = req.query;
  const outletId  = req.query.outlet_id  || req.query.outletId;
  const companyId = req.query.company_id || req.query.companyId;
  const staffId   = req.query.staff_id   || req.query.staffId;
  if (!from || !to) return res.status(400).json({ error: 'from and to required' });
  try {
    const rows = computeAllPayroll(from, to, outletId, staffId);
    const doc  = new PDFDocument({ margin: 40, size: 'A4', layout: 'landscape' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="mise_payroll_${from}_${to}.pdf"`);
    doc.pipe(res);

    brandFonts(doc);
    const { INK, ACCENT, MUT, LINE, TINT, CARD, SAND } = BRAND;
    const PW = doc.page.width, L = 40, R = PW - 40, W = PW - 80;
    doc.page.margins.bottom = 10;  // allow the footer to sit at the page foot without spilling to a new page

    const outletName = outletId ? db.get('SELECT name FROM outlets WHERE id=?',[outletId])?.name : 'All outlets';
    const company    = companyId ? db.get('SELECT name,uen FROM companies WHERE id=?',[companyId]) : null;

    // ── Header band ──
    miseBand(doc, 66);
    miseMark(doc, L, 20, 30);
    BT(doc, 'PUNCH', L + 54, 27, 200, { f:'nura', s:19, c:'#fff', sp:1.2 });
    BT(doc, 'PAYROLL SUMMARY', R - 360, 22, 360, { f:'b', s:8.5, c:SAND, a:'right', sp:1 });
    BT(doc, from + '  –  ' + to, R - 360, 35, 360, { f:'b', s:12, c:'#fff', a:'right' });

    let hy = 82;
    BT(doc, company ? company.name : 'Mise', L, hy, 360, { f:'b', s:12, c:INK }); hy += 16;
    const metaParts = [];
    if (company && company.uen && company.uen !== 'TBC') metaParts.push('UEN ' + company.uen);
    metaParts.push('Outlet: ' + outletName);
    metaParts.push('Generated: ' + new Date().toLocaleDateString('en-SG'));
    metaParts.push(rows.length + ' staff');
    BT(doc, metaParts.join('     \u2022     '), L, hy, W, { f:'r', s:9, c:MUT }); hy += 16;
    doc.moveTo(L, hy).lineTo(R, hy).lineWidth(1.2).strokeColor(ACCENT).stroke(); hy += 8;

    // Table columns
    const cols = [
      { label:'Name',        w:155 },
      { label:'Role',        w:40  },
      { label:'Type',        w:52  },
      { label:'Shifts',      w:38  },
      { label:'Hours',       w:46  },
      { label:'OT hrs',      w:46  },
      { label:'Gross Pay',   w:62  },
      { label:'Emp CPF (\u2013)', w:62 },
      { label:'SHG (\u2013)', w:54  },
      { label:'Net Pay',     w:62  },
      { label:'Er CPF *',    w:54  },
      { label:'SDL *',       w:48  },
    ];

    function drawColHeader(yy) {
      doc.roundedRect(L, yy, W, 19, 6).fill(INK);
      let xx = L;
      cols.forEach(c => { BT(doc, c.label.toUpperCase(), xx + 5, yy + 5.5, c.w - 8, { f:'b', s:7, c:'#fff', sp:0.3 }); xx += c.w; });
      return yy + 19;
    }

    let y = drawColHeader(hy);

    rows.forEach((r, i) => {
      const vals = [
        r.name, r.role,
        r.staff_type === 'fulltime' ? 'Full-time' : 'Part-time',
        String(r.shifts),
        r.totalHours.toFixed(2),
        r.otHours > 0 ? r.otHours.toFixed(2) : '\u2014',
        '$' + r.grossPay.toFixed(2),
        r.hasCPF ? '\u2013$' + r.empCPF.toFixed(2) : '\u2014',
        r.shgTotal > 0 ? '\u2013$' + r.shgTotal.toFixed(2) : '\u2014',
        '$' + r.netPay.toFixed(2),
        r.hasCPF ? '$' + r.erCPF.toFixed(2) : '\u2014',
        r.sdl > 0 ? '$' + r.sdl.toFixed(2) : '\u2014',
      ];

      doc.font('r').fontSize(8);
      const nameH = doc.heightOfString(String(r.name), { width: cols[0].w - 8 });
      const rowH  = Math.max(16, nameH + 7);

      if (y + rowH > doc.page.height - 46) { doc.addPage(); y = drawColHeader(40); }

      if (i % 2 === 0) doc.rect(L, y, W, rowH).fill(CARD);

      let x = L;
      cols.forEach((c, ci) => {
        const txt = String(vals[ci]);
        doc.font(ci === 0 ? 'm' : 'r').fontSize(8);
        const cellH = doc.heightOfString(txt, { width: c.w - 8 });
        const ty = y + Math.max(3, (rowH - cellH) / 2);
        BT(doc, txt, x + 5, ty, c.w - 8, { f: ci === 0 ? 'm' : 'r', s:8, c:INK, tnum: ci >= 3 });
        x += c.w;
      });
      y += rowH;
    });

    // Totals row
    const tot = rows.reduce((a,r) => ({
      hrs:a.hrs+r.totalHours, ot:a.ot+r.otHours, gross:a.gross+r.grossPay, emp:a.emp+r.empCPF,
      shg:a.shg+r.shgTotal, net:a.net+r.netPay, er:a.er+r.erCPF, sdl:a.sdl+r.sdl
    }), { hrs:0, ot:0, gross:0, emp:0, shg:0, net:0, er:0, sdl:0 });

    if (y + 20 > doc.page.height - 46) { doc.addPage(); y = drawColHeader(40); }
    y += 3;
    doc.roundedRect(L, y, W, 19, 6).fill(TINT);
    const totVals = [
      'TOTAL', '', '', rows.length + ' staff',
      tot.hrs.toFixed(2), tot.ot > 0 ? tot.ot.toFixed(2) : '\u2014',
      '$'  + (Math.round(tot.gross*100)/100).toFixed(2),
      '\u2013$' + (Math.round(tot.emp*100)/100).toFixed(2),
      '\u2013$' + (Math.round(tot.shg*100)/100).toFixed(2),
      '$'  + (Math.round(tot.net*100)/100).toFixed(2),
      '$'  + (Math.round(tot.er*100)/100).toFixed(2),
      '$'  + (Math.round(tot.sdl*100)/100).toFixed(2),
    ];
    let tx = L;
    cols.forEach((c, ci) => { BT(doc, totVals[ci], tx + 5, y + 5.5, c.w - 8, { f:'b', s:8, c:ACCENT, tnum: ci >= 3 }); tx += c.w; });

    // Footer
    const fy = doc.page.height - 34;
    doc.moveTo(L, fy).lineTo(R, fy).lineWidth(0.6).strokeColor(LINE).stroke();
    BT(doc, 'SHG is deducted from staff wages.   * Employer CPF and SDL are company costs, not deducted from staff pay.   Computer-generated document, not a tax document.', L, fy + 6, W, { f:'r', s:7.5, c:MUT, lb:false });

    doc.end();
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ── Entity assignments ────────────────────────────────────────────────────────
router.get('/entity-assignments', (req, res) => {
  const { year, month } = req.query;
  try {
    const assignments = db.all(
      `SELECT sea.staff_id, sea.company_id, s.name as staff_name, c.name as company_name, c.uen
       FROM staff_entity_assignments sea
       JOIN staff s ON sea.staff_id=s.id
       JOIN companies c ON sea.company_id=c.id
       WHERE sea.year=? AND sea.month=?`,
      [year, month]
    );
    res.json(assignments);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/entity-assignments', (req, res) => {
  if (!req.session?.user || req.session.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  const { assignments, year, month } = req.body; // [{staffId, companyId}]
  try {
    assignments.forEach(({ staffId, companyId }) => {
      const existing = db.get('SELECT id FROM staff_entity_assignments WHERE staff_id=? AND year=? AND month=?', [staffId, year, month]);
      if (existing) {
        if (companyId) db.run('UPDATE staff_entity_assignments SET company_id=? WHERE id=?', [companyId, existing.id]);
        else db.run('DELETE FROM staff_entity_assignments WHERE id=?', [existing.id]);
      } else if (companyId) {
        db.run('INSERT INTO staff_entity_assignments (staff_id, company_id, year, month) VALUES (?,?,?,?)', [staffId, companyId, year, month]);
      }
    });
    db.saveDB();
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
