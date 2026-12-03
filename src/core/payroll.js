// الرواتب الفنلندية الأساسية: حساب القسيمة، الترحيل، ملخص Tulorekisteri، وقسيمة PDF
// النِّسَب قابلة للتعديل لكل عميل (الافتراضي: 2026)
const { all, get, run } = require('./store');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, title TEXT, hetu TEXT, birth_date TEXT, address TEXT, email TEXT, iban TEXT,
  tax_pct REAL DEFAULT 0, tax_pct_extra REAL DEFAULT 0, tax_limit REAL DEFAULT 0,
  pay_type TEXT DEFAULT 'monthly', salary REAL DEFAULT 0, hourly_rate REAL DEFAULT 0,
  start_date TEXT, end_date TEXT, active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS payslips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL, period TEXT NOT NULL, pay_date TEXT NOT NULL,
  hours REAL, base REAL, extra REAL, bonus REAL, benefit REAL, gross REAL, taxable REAL,
  tax REAL, tyel_emp REAL, unemp_emp REAL, net REAL,
  sotu REAL, tyel_er REAL, unemp_er REAL, accident REAL, grouplife REAL,
  tax_note TEXT, note TEXT, voucher_id INTEGER, status TEXT DEFAULT 'posted',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS payroll_settings (key TEXT PRIMARY KEY, value TEXT);
`;

// المصادر: ETK / Työllisyysrahasto / Verohallinto — نسب 2026
const DEFAULTS = {
  tyel_total: 24.40, tyel_employee: 7.30, tyel_min_month: 71.72,
  unemp_employer: 0.31, unemp_employee: 0.89,
  sotu: 1.91, accident: 0.50, grouplife: 0.06,
  no_card_pct: 60,
};

const ACC = { wages: '5000', benefitContra: '5090', pension: '6100', otherSide: '6400', netPay: '2905', tax: '2910', sotu: '2915', tyel: '2920', unemp: '2925', insurance: '2926' };

const c = (n) => Math.round((Number(n) || 0) * 100);
const e = (n) => Math.round(n) / 100 || 0;
const pct = (cents, p) => Math.round((cents * (Number(p) || 0)) / 100);

function ageAt(birth, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birth || '')) return null;
  const [by, bm, bd] = birth.split('-').map(Number);
  const [y, m, d] = date.split('-').map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

// تاريخ الميلاد من رقم الهوية الفنلندي (henkilötunnus)
function birthFromHetu(hetu) {
  const m = /^(\d{2})(\d{2})(\d{2})([-+A-FU-Y])\d{3}[0-9A-Y]$/i.exec(String(hetu || '').trim());
  if (!m) return null;
  const sep = m[4].toUpperCase();
  const century = sep === '+' ? 1800 : 'ABCDEF'.includes(sep) ? 2000 : 1900;
  return `${century + Number(m[3])}-${m[2]}-${m[1]}`;
}

function validHetu(hetu) {
  const m = /^(\d{6})[-+A-FU-Y](\d{3})([0-9A-Y])$/i.exec(String(hetu || '').trim());
  if (!m) return false;
  const chars = '0123456789ABCDEFHJKLMNPRSTUVWXY';
  return chars[Number(m[1] + m[2]) % 31] === m[3].toUpperCase();
}

// حساب قسيمة واحدة (لا يكتب شيئاً)
// ytd: ما سبق دفعه للموظف في نفس السنة (الأساس الخاضع للضريبة بالسنت)
function calculate(emp, input, s, ytdCents = 0) {
  const r = { ...DEFAULTS, ...s };
  const hours = Number(input.hours) || 0;
  const base = input.base !== undefined && input.base !== '' && input.base !== null
    ? c(input.base)
    : emp.pay_type === 'hourly' ? Math.round(hours * c(emp.hourly_rate)) : c(emp.salary);
  const extra = c(input.extra), bonus = c(input.bonus), benefit = c(input.benefit);
  const gross = base + extra + bonus;            // نقدي
  const taxable = gross + benefit;               // الخاضع للضريبة والاشتراكات
  if (taxable < 0) throw new Error('الراتب لا يمكن أن يكون سالباً');
  const age = ageAt(emp.birth_date, input.payDate);

  // الضريبة حسب بطاقة الضريبة: نسبة أساسية حتى حد الدخل السنوي، ثم النسبة الإضافية
  let tax, taxNote;
  const limit = c(emp.tax_limit);
  if (!(Number(emp.tax_pct) > 0)) {
    tax = pct(taxable, r.no_card_pct);
    taxNote = `بلا بطاقة ضريبة: ${r.no_card_pct}%`;
  } else if (limit > 0) {
    const room = Math.max(0, limit - ytdCents);
    const inBase = Math.min(taxable, room);
    tax = pct(inBase, emp.tax_pct) + pct(taxable - inBase, emp.tax_pct_extra || emp.tax_pct);
    taxNote = taxable > inBase ? `${emp.tax_pct}% حتى الحد ثم ${emp.tax_pct_extra}%` : `${emp.tax_pct}%`;
  } else {
    tax = pct(taxable, emp.tax_pct);
    taxNote = `${emp.tax_pct}%`;
  }

  const tyelApplies = (age === null || (age >= 17 && age < 68)) && taxable >= c(r.tyel_min_month);
  const unempApplies = age === null || (age >= 18 && age < 65);
  const sotuApplies = age === null || (age >= 16 && age < 68);
  const tyel_emp = tyelApplies ? pct(taxable, r.tyel_employee) : 0;
  const tyel_er = tyelApplies ? pct(taxable, r.tyel_total) - tyel_emp : 0;
  const unemp_emp = unempApplies ? pct(taxable, r.unemp_employee) : 0;
  const unemp_er = unempApplies ? pct(taxable, r.unemp_employer) : 0;
  const sotu = sotuApplies ? pct(taxable, r.sotu) : 0;
  const accident = pct(taxable, r.accident);
  const grouplife = pct(taxable, r.grouplife);
  const net = gross - tax - tyel_emp - unemp_emp;

  const notes = [];
  if (age === null) notes.push('تاريخ الميلاد غير مسجّل: طُبّقت كل الاشتراكات');
  if (!tyelApplies && taxable > 0) notes.push(age !== null && (age < 17 || age >= 68) ? `العمر ${age}: لا اشتراك TyEL` : 'الراتب أقل من حد TyEL الشهري');
  if (!unempApplies) notes.push(`العمر ${age}: لا تأمين بطالة`);
  if (net < 0) notes.push('صافي الراتب سالب — راجع المزايا العينية');

  return {
    employee_id: emp.id, name: emp.name, period: input.period, pay_date: input.payDate, hours,
    base: e(base), extra: e(extra), bonus: e(bonus), benefit: e(benefit), gross: e(gross), taxable: e(taxable),
    tax: e(tax), tyel_emp: e(tyel_emp), unemp_emp: e(unemp_emp), net: e(net),
    sotu: e(sotu), tyel_er: e(tyel_er), unemp_er: e(unemp_er), accident: e(accident), grouplife: e(grouplife),
    employer_cost: e(gross + sotu + tyel_er + unemp_er + accident + grouplife),
    tax_note: taxNote, notes, note: input.note || '',
  };
}

// سطور القيد: الإجمالي مدين على الرواتب، والاقتطاعات والاشتراكات دائنة على حسابات الالتزامات
function voucherLines(p) {
  const L = [];
  const add = (account, debit, credit, description) => { if (c(debit) || c(credit)) L.push({ account, debit: e(c(debit)), credit: e(c(credit)), description }); };
  add(ACC.wages, p.gross + p.benefit, 0, 'Palkka');
  add(ACC.benefitContra, 0, p.benefit, 'Luontoisedut');
  add(ACC.pension, p.tyel_er, 0, 'TyEL työnantaja');
  add(ACC.otherSide, e(c(p.sotu) + c(p.unemp_er) + c(p.accident) + c(p.grouplife)), 0, 'Sotu, TVR, tapaturma, ryhmähenki');
  add(ACC.tax, 0, p.tax, 'Ennakonpidätys');
  add(ACC.sotu, 0, p.sotu, 'Työnantajan sairausvakuutusmaksu');
  add(ACC.tyel, 0, e(c(p.tyel_emp) + c(p.tyel_er)), 'TyEL');
  add(ACC.unemp, 0, e(c(p.unemp_emp) + c(p.unemp_er)), 'Työttömyysvakuutus');
  add(ACC.insurance, 0, e(c(p.accident) + c(p.grouplife)), 'Tapaturma- ja ryhmähenkivakuutus');
  add(ACC.netPay, 0, p.net, 'Nettopalkka');
  const d = L.reduce((s, l) => s + c(l.debit), 0), k = L.reduce((s, l) => s + c(l.credit), 0);
  if (d !== k) throw new Error(`القيد غير متوازن (${e(d)} / ${e(k)})`);
  return L;
}

function addDays(date, n) {
  const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}

class Payroll {
  constructor({ store, ledger }) { Object.assign(this, { store, ledger }); this.ready = new Set(); }

  _db(cid) {
    const db = this.store.client(cid);
    if (!this.ready.has(db)) { db.exec(SCHEMA); this.ready.add(db); }
    return db;
  }

  settings(cid) {
    const db = this._db(cid);
    const out = { ...DEFAULTS };
    for (const r of all(db, 'SELECT key,value FROM payroll_settings')) if (r.key in DEFAULTS) out[r.key] = Number(r.value);
    return out;
  }
  saveSettings(cid, s) {
    this._db(cid);
    this.store.withClient(cid, (db) => {
      for (const k of Object.keys(DEFAULTS)) {
        if (s[k] === undefined || s[k] === '') continue;
        const v = Number(s[k]);
        if (!Number.isFinite(v) || v < 0 || v > 100) throw new Error(`قيمة غير صحيحة: ${k}`);
        run(db, 'INSERT INTO payroll_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [k, String(v)]);
      }
      run(db, "INSERT INTO audit(action,entity,after_json) VALUES('payroll_settings','payroll',?)", [JSON.stringify(s)]);
    });
    return this.settings(cid);
  }

  employees(cid, includeInactive = true) {
    return all(this._db(cid), `SELECT * FROM employees ${includeInactive ? '' : 'WHERE active=1'} ORDER BY active DESC, name`);
  }
  saveEmployee(cid, emp) {
    this._db(cid);
    const name = String(emp.name || '').trim();
    if (!name) throw new Error('اسم الموظف مطلوب');
    const hetu = String(emp.hetu || '').trim().toUpperCase();
    if (hetu && !validHetu(hetu)) throw new Error('رقم الهوية الفنلندي (henkilötunnus) غير صحيح');
    const birth = emp.birth_date || birthFromHetu(hetu) || null;
    if (birth && !/^\d{4}-\d{2}-\d{2}$/.test(birth)) throw new Error('تاريخ الميلاد غير صحيح');
    const iban = String(emp.iban || '').replace(/\s/g, '').toUpperCase();
    const n = (v) => Number(v) || 0;
    if (n(emp.tax_pct) > 100 || n(emp.tax_pct_extra) > 100) throw new Error('نسبة الضريبة غير صحيحة');
    const pay_type = emp.pay_type === 'hourly' ? 'hourly' : 'monthly';
    const row = [name, String(emp.title || '').trim(), hetu, birth, String(emp.address || '').trim(), String(emp.email || '').trim(), iban,
      n(emp.tax_pct), n(emp.tax_pct_extra), n(emp.tax_limit), pay_type, n(emp.salary), n(emp.hourly_rate), emp.start_date || null, emp.end_date || null, emp.active === false || emp.active === 0 ? 0 : 1];
    return this.store.withClient(cid, (db) => {
      let id = Number(emp.id) || 0;
      if (id) run(db, 'UPDATE employees SET name=?,title=?,hetu=?,birth_date=?,address=?,email=?,iban=?,tax_pct=?,tax_pct_extra=?,tax_limit=?,pay_type=?,salary=?,hourly_rate=?,start_date=?,end_date=?,active=? WHERE id=?', [...row, id]);
      else id = run(db, 'INSERT INTO employees(name,title,hetu,birth_date,address,email,iban,tax_pct,tax_pct_extra,tax_limit,pay_type,salary,hourly_rate,start_date,end_date,active) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', row);
      run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('employee_save','employee',?,?)", [id, JSON.stringify({ name, pay_type, tax_pct: n(emp.tax_pct) })]);
      return id;
    });
  }

  _ytd(db, empId, payDate, exceptId = 0) {
    return c(get(db, "SELECT COALESCE(SUM(taxable),0) t FROM payslips WHERE employee_id=? AND status='posted' AND substr(pay_date,1,4)=? AND pay_date<=? AND id<>?",
      [empId, payDate.slice(0, 4), payDate, exceptId]).t);
  }

  // inputs: [{employeeId, hours, base, extra, bonus, benefit, note}]
  preview(cid, period, payDate, inputs) {
    if (!/^\d{4}-\d{2}$/.test(period || '')) throw new Error('الفترة يجب أن تكون بصيغة YYYY-MM');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(payDate || '')) throw new Error('تاريخ الدفع غير صحيح');
    const db = this._db(cid);
    const s = this.settings(cid);
    const out = [];
    const ytdRun = new Map();
    for (const inp of inputs || []) {
      const emp = get(db, 'SELECT * FROM employees WHERE id=?', [inp.employeeId]);
      if (!emp) throw new Error('الموظف غير موجود');
      const ytd = this._ytd(db, emp.id, payDate) + (ytdRun.get(emp.id) || 0);
      const p = calculate(emp, { ...inp, period, payDate }, s, ytd);
      ytdRun.set(emp.id, (ytdRun.get(emp.id) || 0) + c(p.taxable));
      if (get(db, "SELECT id FROM payslips WHERE employee_id=? AND period=? AND status='posted'", [emp.id, period])) p.notes.push('توجد قسيمة مرحّلة لهذا الموظف في نفس الفترة');
      out.push(p);
    }
    return out;
  }

  run(cid, period, payDate, inputs) {
    const slips = this.preview(cid, period, payDate, inputs).filter((p) => p.taxable > 0);
    if (!slips.length) throw new Error('لا توجد رواتب للترحيل');
    const db = this._db(cid);
    if (get(db, 'SELECT period FROM locked_periods WHERE period=?', [payDate.slice(0, 7)])) throw new Error(`الفترة ${payDate.slice(0, 7)} مقفلة`);
    for (const a of Object.values(ACC)) if (!get(db, 'SELECT number FROM accounts WHERE number=?', [a])) throw new Error(`الحساب ${a} غير موجود في دليل الحسابات`);
    for (const p of slips) if (get(db, "SELECT id FROM payslips WHERE employee_id=? AND period=? AND status='posted'", [p.employee_id, period])) throw new Error(`${p.name}: توجد قسيمة مرحّلة لنفس الفترة. ألغِها أولاً`);
    return this.store.withClient(cid, (db) => slips.map((p) => {
      const lines = voucherLines(p);
      const number = get(db, 'SELECT COALESCE(MAX(number),0)+1 n FROM vouchers').n;
      const vid = run(db, 'INSERT INTO vouchers(number,date,description) VALUES(?,?,?)', [number, payDate, `Palkka ${period} — ${p.name}`]);
      for (const l of lines) run(db, 'INSERT INTO lines(voucher_id,account,debit,credit,description) VALUES(?,?,?,?,?)', [vid, l.account, l.debit, l.credit, l.description]);
      const id = run(db, `INSERT INTO payslips(employee_id,period,pay_date,hours,base,extra,bonus,benefit,gross,taxable,tax,tyel_emp,unemp_emp,net,sotu,tyel_er,unemp_er,accident,grouplife,tax_note,note,voucher_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [p.employee_id, period, payDate, p.hours, p.base, p.extra, p.bonus, p.benefit, p.gross, p.taxable, p.tax, p.tyel_emp, p.unemp_emp, p.net, p.sotu, p.tyel_er, p.unemp_er, p.accident, p.grouplife, p.tax_note, p.note, vid]);
      run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('payroll_run','payslip',?,?)", [id, JSON.stringify({ name: p.name, period, gross: p.gross, net: p.net, voucher: number })]);
      return { id, voucher: number, name: p.name, net: p.net };
    }));
  }

  list(cid, year) {
    const db = this._db(cid);
    return all(db, `SELECT p.*, e.name, e.email, v.number voucher_number FROM payslips p JOIN employees e ON e.id=p.employee_id LEFT JOIN vouchers v ON v.id=p.voucher_id
      ${year ? 'WHERE substr(p.pay_date,1,4)=?' : ''} ORDER BY p.pay_date DESC, e.name`, year ? [String(year)] : []);
  }

  get(cid, id) {
    const db = this._db(cid);
    const p = get(db, 'SELECT * FROM payslips WHERE id=?', [id]);
    if (!p) throw new Error('القسيمة غير موجودة');
    const emp = get(db, 'SELECT * FROM employees WHERE id=?', [p.employee_id]);
    const ytd = get(db, "SELECT COALESCE(SUM(gross),0) gross, COALESCE(SUM(taxable),0) taxable, COALESCE(SUM(tax),0) tax, COALESCE(SUM(tyel_emp),0) tyel, COALESCE(SUM(unemp_emp),0) unemp, COALESCE(SUM(net),0) net FROM payslips WHERE employee_id=? AND status='posted' AND substr(pay_date,1,4)=? AND pay_date<=?",
      [p.employee_id, p.pay_date.slice(0, 4), p.pay_date]);
    return { slip: p, emp, ytd };
  }

  cancel(cid, id, date) {
    const db = this._db(cid);
    const p = get(db, 'SELECT * FROM payslips WHERE id=?', [id]);
    if (!p) throw new Error('القسيمة غير موجودة');
    if (p.status !== 'posted') throw new Error('القسيمة ملغاة مسبقاً');
    this.ledger.reverse(cid, p.voucher_id, date || p.pay_date, { payroll: true });
    this.store.withClient(cid, (db) => {
      run(db, "UPDATE payslips SET status='cancelled' WHERE id=?", [id]);
      run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('payroll_cancel','payslip',?,?)", [id, JSON.stringify({ period: p.period })]);
    });
    return true;
  }

  // ملخص شهر الدفع: ما يُبلّغ لـ Tulorekisteri ولإقرار الضرائب الذاتية ولشركة التقاعد
  summary(cid, month) {
    const db = this._db(cid);
    const slips = all(db, "SELECT p.*, e.name, e.hetu FROM payslips p JOIN employees e ON e.id=p.employee_id WHERE p.status='posted' AND substr(p.pay_date,1,7)=? ORDER BY p.pay_date, e.name", [month]);
    const sum = (k) => e(slips.reduce((s, p) => s + c(p[k]), 0));
    const [y, m] = month.split('-').map(Number);
    const due = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-12`;
    const tulorekisteri = slips.map((p) => ({
      id: p.id, name: p.name, hetu: p.hetu, pay_date: p.pay_date, deadline: addDays(p.pay_date, 5),
      items: [
        ['201', 'Aikapalkka', e(c(p.base) + c(p.extra))],
        ['203', 'Bonuspalkka', p.bonus],
        ['317', 'Muu luontoisetu', p.benefit],
        ['402', 'Ennakonpidätys', p.tax],
        ['413', 'Työntekijän työeläkevakuutusmaksu', p.tyel_emp],
        ['414', 'Työntekijän työttömyysvakuutusmaksu', p.unemp_emp],
      ].filter((i) => c(i[2]) !== 0),
    }));
    return {
      month, count: slips.length, gross: sum('gross'), benefit: sum('benefit'), taxable: sum('taxable'), net: sum('net'),
      selfAssessed: { tax: sum('tax'), sotu: sum('sotu'), total: e(c(sum('tax')) + c(sum('sotu'))), due },
      tyel: e(c(sum('tyel_emp')) + c(sum('tyel_er'))), unemployment: e(c(sum('unemp_emp')) + c(sum('unemp_er'))),
      insurance: e(c(sum('accident')) + c(sum('grouplife'))), tulorekisteri,
    };
  }
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const fi = (n) => (Number(n) || 0).toLocaleString('fi-FI', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fd = (d) => (d ? d.split('-').reverse().join('.') : '');

// قسيمة الراتب (Palkkalaskelma) بالفنلندية — وثيقة رسمية للموظف
function payslipHtml({ slip: p, emp, ytd }, client) {
  const row = (label, v, cls = '') => (c(v) ? `<tr class="${cls}"><td>${label}</td><td class="n">${fi(v)} €</td></tr>` : '');
  return `<!DOCTYPE html><html lang="fi"><head><meta charset="utf-8"><style>
  body{font-family:Arial,Helvetica,sans-serif;font-size:11pt;color:#111;margin:36px}
  h1{font-size:20pt;margin:0 0 4px} .muted{color:#666;font-size:9.5pt}
  .top{display:flex;justify-content:space-between;margin-bottom:22px}
  table{width:100%;border-collapse:collapse;margin:8px 0 16px} td,th{padding:5px 6px;border-bottom:1px solid #ddd;text-align:left}
  .n{text-align:right;white-space:nowrap} .tot td{font-weight:bold;border-top:2px solid #111} h2{font-size:12pt;margin:18px 0 4px}
  .net{font-size:14pt;font-weight:bold;background:#f2f5fb} .cancel{color:#b00;font-weight:bold;font-size:14pt}
  </style></head><body>
  <div class="top"><div><h1>PALKKALASKELMA</h1><div class="muted">Palkkakausi ${esc(p.period)} · Maksupäivä ${fd(p.pay_date)}</div>
    ${p.status === 'cancelled' ? '<div class="cancel">MITÄTÖITY</div>' : ''}</div>
    <div style="text-align:right"><b>${esc(client.name)}</b><br>${esc(client.business_id || '')}<br>${esc(client.address || '')}</div></div>
  <table><tr><td><b>${esc(emp.name)}</b>${emp.title ? `<br>${esc(emp.title)}` : ''}<br>${esc(emp.address || '')}</td>
    <td class="n">Tili: ${esc(emp.iban || '—')}<br>Veroprosentti: ${esc(p.tax_note || '')}</td></tr></table>
  <h2>Ansiot</h2><table>
    ${row(`Peruspalkka${p.hours ? ` (${fi(p.hours)} h)` : ''}`, p.base)}${row('Lisät', p.extra)}${row('Bonus', p.bonus)}
    <tr class="tot"><td>Rahapalkka yhteensä</td><td class="n">${fi(p.gross)} €</td></tr>
    ${row('Luontoisedut (verotusarvo)', p.benefit)}${c(p.benefit) ? `<tr><td>Ennakonpidätyksen alainen palkka</td><td class="n">${fi(p.taxable)} €</td></tr>` : ''}
  </table>
  <h2>Vähennykset</h2><table>
    ${row('Ennakonpidätys', p.tax)}${row('Työeläkevakuutusmaksu (TyEL)', p.tyel_emp)}${row('Työttömyysvakuutusmaksu', p.unemp_emp)}
    <tr class="tot net"><td>Maksetaan tilille</td><td class="n">${fi(p.net)} €</td></tr></table>
  <h2>Kertymät ${esc(p.pay_date.slice(0, 4))}</h2><table>
    <tr><td>Palkat</td><td class="n">${fi(ytd.taxable)} €</td></tr><tr><td>Ennakonpidätys</td><td class="n">${fi(ytd.tax)} €</td></tr>
    <tr><td>TyEL</td><td class="n">${fi(ytd.tyel)} €</td></tr><tr><td>Työttömyysvakuutus</td><td class="n">${fi(ytd.unemp)} €</td></tr></table>
  ${p.note ? `<div class="muted">${esc(p.note)}</div>` : ''}
  <div class="muted" style="margin-top:28px">Laadittu Kirjuri Pro -ohjelmalla.</div></body></html>`;
}

module.exports = { Payroll, calculate, voucherLines, DEFAULTS, ACC, birthFromHetu, validHetu, ageAt, payslipHtml };
