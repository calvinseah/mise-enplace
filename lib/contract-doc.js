'use strict';
// Employment documents for MISE Punch: the part-time contract, the full-time contract and the
// probation confirmation letter. Each is built from a template (wording the admin can edit in
// Contracts › Wording) plus the details typed in when it is issued. The finished wording is
// saved on the contract when it is issued, so later wording changes never alter a document
// someone has already been sent or signed. The PDF is drawn from that saved document and the
// two signatures, so the stored record and the PDF always agree.
const path = require('path');
const PDFDocument = require('pdfkit');
const MARK = require('./mark');

const KINDS = {
  parttime: 'Part-time employment contract',
  fulltime: 'Full-time employment contract',
  confirmation: 'Confirmation of employment',
};

// What is asked for when issuing each kind. `from` fills it from the staff record.
const FIELDS = {
  parttime: [
    ['position', 'Position', 'text', { from: 'role' }],
    ['hourly_rate', 'Hourly rate (SGD)', 'money', { from: 'hourly_rate' }],
    ['start_date', 'Start date', 'date'],
    ['work_location', 'Main place of work', 'text', { def: 'Any outlet of the group in Singapore' }],
  ],
  fulltime: [
    ['position', 'Position', 'text', { from: 'role' }],
    ['start_date', 'Start date', 'date'],
    ['monthly_salary', 'Basic monthly salary (SGD)', 'money', { from: 'monthly_salary' }],
    ['probation_months', 'Probation (months)', 'number', { def: '3' }],
    ['work_location', 'Main place of work', 'text', { def: 'Any outlet of the group in Singapore' }],
    ['hours_per_week', 'Normal hours a week', 'number', { def: '44' }],
    ['days_per_week', 'Working days a week', 'text', { def: '5.5 days' }],
    ['annual_leave', 'Annual leave (days a year)', 'number', { def: '7' }],
    ['notice_probation', 'Notice during probation', 'text', { def: '1 week' }],
    ['notice_confirmed', 'Notice after confirmation', 'text', { def: '1 month' }],
  ],
  confirmation: [
    ['position', 'Position', 'text', { from: 'role' }],
    ['start_date', 'Employment start date', 'date'],
    ['probation_end', 'Probation completed on', 'date'],
    ['confirm_date', 'Confirmed with effect from', 'date'],
    ['monthly_salary', 'Monthly salary (SGD)', 'money', { from: 'monthly_salary' }],
    ['annual_leave', 'Annual leave', 'text', { def: '7 days a year, pro-rated for the rest of this year' }],
    ['medical_leave', 'Medical (sick) leave', 'text', { def: '14 days outpatient and 60 days hospitalisation a year (inclusive)' }],
  ],
};

const SHARED = {
  confidentiality: ['Confidentiality', 'The Employee agrees to keep all business information, client data, trade secrets, and proprietary information of the Employer strictly confidential, both during and after the term of employment. Breach of this clause may result in immediate termination and legal action.'],
  conduct: ['Code of Conduct', 'The Employee is expected to conduct themselves professionally at all times, adhere to the Employer\u2019s policies and procedures, treat colleagues, clients, and stakeholders with respect, and maintain the reputation and integrity of the Company.'],
  ip: ['Intellectual Property', 'All work product, inventions, creative works, and deliverables produced by the Employee in the course of employment shall remain the sole property of the Company. The Employee waives any moral rights to such works to the fullest extent permitted by law.'],
  law: ['Governing Law', 'This Agreement shall be governed by and construed in accordance with the laws of the Republic of Singapore. Disputes shall be resolved through good-faith negotiation, failing which, through the appropriate Singapore courts or tribunals.'],
  entire: ['Entire Agreement', 'This Agreement constitutes the entire agreement between the parties and supersedes all prior discussions or representations. Any amendments must be made in writing and signed by both parties.'],
};

// Standard wording. Placeholders in {braces} are filled from the details above.
// A line starting with "- " is a bullet point.
const DEFAULT_TEMPLATES = {
  parttime: { clauses: [
    ['Working Hours', 'The Employee shall work on a part-time basis as mutually agreed between the parties. Scheduled working hours and days shall be confirmed in writing prior to the commencement of each work period. The Employer reserves the right to adjust working hours with reasonable notice.'],
    ['Remuneration', 'The Employee shall be paid at an hourly rate of ${hourly_rate}, on a monthly basis by 7 days following each calendar month via bank transfer. The Employer shall provide a monthly pay slip detailing hours worked and total remuneration.'],
    SHARED.confidentiality, SHARED.conduct,
    ['Termination', 'Either party may terminate this agreement by providing written notice as follows:\n- During probation (if applicable): 1 week\u2019s notice or payment in lieu\n- After confirmation: 2 weeks\u2019 notice or payment in lieu\n- The Employer may terminate immediately without notice in cases of gross misconduct, dishonesty, or serious breach of contract.'],
    SHARED.ip, SHARED.law, SHARED.entire,
  ] },
  fulltime: { clauses: [
    ['Commencement and Probation', 'The Employee\u2019s employment begins on {start_date}. The first {probation_months} months are a probationary period. The Employer may extend the probationary period by notice in writing. On successful completion of probation, the Employer will confirm the Employee\u2019s appointment in writing.'],
    ['Position and Duties', 'The Employee is employed as {position} and shall perform the duties of that role and any other reasonable duties assigned by the Employer. The Employee\u2019s main place of work is {work_location}. The Employee may be required to work at other outlets of the Employer or its related companies in Singapore.'],
    ['Working Hours', 'The Employee\u2019s normal working hours are {hours_per_week} hours a week over {days_per_week}, on a roster set by the Employer, with one rest day each week. Where the Employment Act applies, overtime is paid at not less than 1.5 times the hourly basic rate of pay, and only for overtime approved by the Employer in advance.'],
    ['Remuneration', 'The Employee\u2019s basic salary is ${monthly_salary} a month, paid by bank transfer within 7 days after the end of each calendar month. The Employer will make CPF contributions as required by law and provide an itemised pay slip each month.'],
    ['Annual Leave', 'The Employee is entitled to {annual_leave} days of paid annual leave for each completed year of service, pro-rated in the first year and increasing as required by the Employment Act. Leave must be applied for in advance and approved by the Employer.'],
    ['Sick Leave', 'After 3 months of service, the Employee is entitled to paid sick leave as provided under the Employment Act: up to 14 days of outpatient sick leave and up to 60 days of hospitalisation leave (inclusive of the 14 days) a year, supported by a medical certificate. The Employee must inform the Employer on the first day of absence.'],
    ['Public Holidays', 'The Employee is entitled to the gazetted public holidays in Singapore. If the Employee is required to work on a public holiday, the Employer will provide an extra day\u2019s pay or a replacement day off, as provided under the Employment Act.'],
    SHARED.confidentiality, SHARED.conduct,
    ['Termination', 'Either party may end the employment by giving written notice or salary in lieu of notice as follows:\n- During probation: {notice_probation}\n- After confirmation: {notice_confirmed}\n- The Employer may end the employment without notice for misconduct, as provided under the Employment Act.'],
    SHARED.ip, SHARED.law, SHARED.entire,
  ] },
  confirmation: { paragraphs: [
    'We are pleased to inform you that, following the successful completion of your probationary period on {probation_end}, you have been confirmed in your appointment as {position} with {company} with effect from {confirm_date}.',
    'On behalf of the Company, we thank you for your contribution during your probation and congratulate you on your confirmation. The key terms of your employment are set out below.',
    '[terms]',
    'All other terms and conditions of your employment remain as set out in your letter of appointment and the Company\u2019s policies, which may be updated from time to time and are available through the Company\u2019s staff management system.',
    'We look forward to your continued commitment and wish you every success in your role.',
  ] },
};

const money = (v) => { const n = Number(String(v || '').replace(/[^0-9.]/g, '')); return isFinite(n) && n > 0 ? n.toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ''; };
const fmtDate = (iso) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return String(iso || ''); const [y, m, d] = iso.split('-').map(Number); return d + ' ' + ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1] + ' ' + y; };

// The details as they appear in the document (money with commas, dates written out).
function shown(kind, details, company) {
  const out = { company: company.name || '' };
  for (const [k, , type] of FIELDS[kind]) {
    const v = details[k];
    out[k] = type === 'money' ? money(v) : type === 'date' ? fmtDate(v) : String(v == null ? '' : v).trim();
  }
  return out;
}
const fill = (text, vals) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vals[k] !== undefined && vals[k] !== '' ? vals[k] : '________'));

// Turn the template + details into the finished document that is saved and shown.
function build({ kind, details, company, staff, templates }) {
  if (!KINDS[kind]) throw new Error('Unknown document type');
  const tpl = (templates && templates[kind]) || DEFAULT_TEMPLATES[kind];
  const v = shown(kind, details, company);
  const doc = {
    kind, title: KINDS[kind],
    company: { name: company.name || '', uen: company.uen || '', address: company.address || '' },
    employee: { name: staff.name || '', nric: staff.nric || '', bank: staff.bank || '' },
    rows: [], clauses: [], paragraphs: [],
  };
  if (kind === 'confirmation') {
    doc.rows = [['Position', v.position], ['Employment start date', v.start_date], ['Probation completed', v.probation_end], ['Confirmation effective', v.confirm_date],
      ['Monthly salary', v.monthly_salary ? 'SGD ' + v.monthly_salary : ''], ['Annual leave', v.annual_leave], ['Medical (sick) leave', v.medical_leave]].filter((r) => r[1]);
    doc.paragraphs = (tpl.paragraphs || DEFAULT_TEMPLATES.confirmation.paragraphs).map((p) => (p.trim() === '[terms]' ? '[terms]' : fill(p, v)));
  } else {
    doc.rows = kind === 'fulltime'
      ? [['Position', v.position], ['Employment type', 'Full-time'], ['Start date', v.start_date], ['Basic monthly salary', v.monthly_salary ? 'SGD ' + v.monthly_salary : ''], ['Probation', v.probation_months ? v.probation_months + ' months' : ''], ['Place of work', v.work_location]]
      : [['Position', v.position], ['Employment type', 'Part-time'], ['Start date', v.start_date], ['Hourly rate', v.hourly_rate ? 'SGD ' + v.hourly_rate : ''], ['Place of work', v.work_location]];
    doc.rows = doc.rows.filter((r) => r[1]);
    doc.clauses = (tpl.clauses || []).map((c) => ({ h: c[0], t: fill(c[1], v) }));
  }
  return doc;
}

// ---- PDF ----
const B = { INK: '#3E362E', ACCENT: '#865D36', MUT: '#5C5248', LINE: '#DDD2C5', CARD: '#F6F1EA', SAND: '#DCCFC0' };
function fonts(pdf) { for (const [k, f] of Object.entries({ r: 'PlusJakartaSans-Regular.ttf', m: 'PlusJakartaSans-SemiBold.ttf', b: 'PlusJakartaSans-Bold.ttf' })) { try { pdf.registerFont(k, path.join(__dirname, '../fonts', f)); } catch (e) {} } }
const img = (dataUrl) => { const m = /^data:image\/(png|jpe?g);base64,(.+)$/.exec(String(dataUrl || '')); return m ? Buffer.from(m[2], 'base64') : null; };
const sgDateTime = (iso) => { const d = new Date(new Date(iso).getTime() + 8 * 3600e3); return fmtDate(d.toISOString().slice(0, 10)) + ', ' + d.toISOString().slice(11, 16) + ' (Singapore time)'; };

// rec: { doc, ref, employer: {name, designation, image}, signed: {name, image, at, ip, mobile} | null }
function pdf(rec) {
  return new Promise((resolve, reject) => {
    const d = rec.doc;
    const p = new PDFDocument({ size: 'A4', margins: { top: 50, bottom: 60, left: 50, right: 50 }, info: { Title: d.title + ' \u2014 ' + d.employee.name, Author: d.company.name } });
    fonts(p);
    const bufs = []; p.on('data', (x) => bufs.push(x)); p.on('end', () => resolve(Buffer.concat(bufs))); p.on('error', reject);
    const W = p.page.width, L = 50, R = W - 50, CW = R - L;
    const T = (s, x, y, w, o = {}) => p.font(o.f || 'r').fontSize(o.s || 9.5).fillColor(o.c || B.INK).text(String(s), x, y, { width: w, align: o.a || 'left', lineGap: o.lg == null ? 2 : o.lg, characterSpacing: o.sp || 0 });
    const room = (h) => { if (p.y + h > p.page.height - 70) { p.addPage(); p.y = 50; } };

    // letterhead
    p.rect(0, 0, W, 92).fill(B.INK);
    p.save().translate(L, 26).scale(30 / MARK.h).path(MARK.d).fill('#fff', 'even-odd'); p.restore();
    T(d.company.name || 'The Black Hole Group', L + 52, 26, CW * 0.6, { f: 'b', s: 13, c: '#fff' });
    T([d.company.uen ? 'UEN ' + d.company.uen : '', (d.company.address || '').replace(/\n/g, ', ')].filter(Boolean).join('  \u00b7  '), L + 52, 46, CW * 0.62, { s: 8, c: B.SAND });
    T(d.title.toUpperCase(), R - 200, 30, 200, { f: 'b', s: 8, c: B.SAND, a: 'right', sp: 0.8 });
    T('Ref ' + rec.ref, R - 200, 44, 200, { s: 8, c: B.SAND, a: 'right' });
    p.y = 112;

    const kv = (rows) => {
      const lw = 150; let y = p.y;
      const h = rows.reduce((a, r) => a + Math.max(16, p.font('m').fontSize(9.5).heightOfString(r[1] || '\u2014', { width: CW - lw - 24 }) + 7), 0) + 10;
      room(h); y = p.y;
      p.roundedRect(L, y, CW, h, 6).fill(B.CARD);
      let yy = y + 7;
      for (const [k, v] of rows) { T(k, L + 12, yy, lw, { c: B.MUT, s: 9 }); T(v || '\u2014', L + 12 + lw, yy, CW - lw - 24, { f: 'm' }); yy += Math.max(16, p.heightOfString(v || '\u2014', { width: CW - lw - 24 }) + 7); }
      p.y = y + h + 12;
    };
    const para = (txt, o = {}) => { const lines = String(txt).split('\n'); for (const ln of lines) { const bullet = /^\s*-\s+/.test(ln); const t = ln.replace(/^\s*-\s+/, ''); const x = bullet ? L + 14 : L, w = bullet ? CW - 14 : CW; room(p.font(o.f || 'r').fontSize(9.5).heightOfString(t, { width: w }) + 4); const y = p.y; if (bullet) T('\u2022', L + 3, y, 10); T(t, x, y, w, o); p.moveDown(bullet ? 0.15 : 0.35); } };

    if (d.kind === 'confirmation') {
      const today = rec.issued ? fmtDate(rec.issued.slice(0, 10)) : '';
      T(today, L, p.y, CW, { c: B.MUT }); p.moveDown(0.3);
      T('PRIVATE & CONFIDENTIAL', L, p.y, CW, { f: 'b', s: 8, c: B.MUT, sp: 0.6 }); p.moveDown(0.8);
      T(d.employee.name, L, p.y, CW, { f: 'b', s: 10.5 }); if (d.employee.nric) { p.moveDown(0.1); T('NRIC/FIN ' + d.employee.nric, L, p.y, CW, { s: 8.5, c: B.MUT }); }
      p.moveDown(0.9);
      T('Dear ' + (d.employee.name.split(' ')[0] || d.employee.name) + ',', L, p.y, CW); p.moveDown(0.6);
      T('RE: CONFIRMATION OF EMPLOYMENT', L, p.y, CW, { f: 'b', sp: 0.3 }); p.moveDown(0.6);
      for (const t of d.paragraphs) { if (t === '[terms]') kv(d.rows); else para(t); }
    } else {
      T('PARTIES', L, p.y, CW, { f: 'b', s: 8, c: B.ACCENT, sp: 0.8 }); p.moveDown(0.4);
      const y0 = p.y, half = CW / 2 - 10;
      T('Employer', L, y0, half, { f: 'b', s: 8, c: B.MUT }); T('Employee', L + CW / 2 + 10, y0, half, { f: 'b', s: 8, c: B.MUT });
      const left = [d.company.name, d.company.uen ? 'UEN ' + d.company.uen : '', (d.company.address || '').replace(/\n/g, ', ')].filter(Boolean).join('\n');
      const right = [d.employee.name, d.employee.nric ? 'NRIC/FIN ' + d.employee.nric : '', rec.signed && rec.signed.mobile ? 'Mobile ' + rec.signed.mobile : '', d.employee.bank ? 'Bank ' + d.employee.bank : ''].filter(Boolean).join('\n');
      T(left, L, y0 + 12, half, { f: 'm' }); const hl = p.y;
      T(right, L + CW / 2 + 10, y0 + 12, half, { f: 'm' }); p.y = Math.max(hl, p.y) + 14;
      T('EMPLOYMENT DETAILS', L, p.y, CW, { f: 'b', s: 8, c: B.ACCENT, sp: 0.8 }); p.moveDown(0.4);
      kv(d.rows);
      T('TERMS AND CONDITIONS', L, p.y, CW, { f: 'b', s: 8, c: B.ACCENT, sp: 0.8 }); p.moveDown(0.5);
      d.clauses.forEach((c, i) => { room(40); T((i + 1) + '. ' + c.h, L, p.y, CW, { f: 'b' }); p.moveDown(0.15); para(c.t); p.moveDown(0.3); });
    }

    // signatures
    room(170);
    p.moveDown(0.6);
    if (d.kind !== 'confirmation') { T('By signing below, both parties confirm they have read, understood, and agree to the terms of this contract.', L, p.y, CW, { s: 8.5, c: B.MUT }); p.moveDown(0.8); }
    else { T('Yours sincerely,', L, p.y, CW); p.moveDown(0.2); T('for and on behalf of ' + d.company.name, L, p.y, CW, { f: 'm' }); p.moveDown(0.6); }
    const ys = p.y, colW = CW / 2 - 16, xr = L + CW / 2 + 16;
    const sigBox = (x, image, name, line1, line2) => {
      const b = img(image); if (b) { try { p.image(b, x, ys, { fit: [colW * 0.75, 54] }); } catch (e) {} }
      p.moveTo(x, ys + 58).lineTo(x + colW, ys + 58).lineWidth(0.8).strokeColor(B.INK).stroke();
      T(name || '', x, ys + 63, colW, { f: 'b' }); T(line1 || '', x, ys + 77, colW, { s: 8.5, c: B.MUT }); if (line2) T(line2, x, ys + 89, colW, { s: 8, c: B.MUT });
    };
    const e = rec.employer || {};
    sigBox(L, e.image, e.name, [e.designation, d.kind === 'confirmation' ? '' : 'Authorised signatory'].filter(Boolean).join(' \u00b7 '), d.company.name);
    const s = rec.signed;
    sigBox(xr, s && s.image, s ? s.name : d.employee.name, d.kind === 'confirmation' ? 'Acknowledged and accepted' : 'Employee', s ? 'Signed ' + sgDateTime(s.at) : 'Not signed yet');
    p.y = ys + 110;
    if (s) { room(30); T('Signed electronically through MISE Punch on ' + sgDateTime(s.at) + (s.ip ? ' from ' + s.ip : '') + '. Document ref ' + rec.ref + '.', L, p.y, CW, { s: 7.5, c: B.MUT }); }

    // page numbers
    p.end();
  });
}

module.exports = { KINDS, FIELDS, DEFAULT_TEMPLATES, build, pdf, fmtDate };
