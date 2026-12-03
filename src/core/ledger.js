// المحرك المحاسبي: الترحيل بالقيد المزدوج، الرفض، القيد العكسي، قفل الفترات، التقارير
const fs = require('fs');
const path = require('path');
const { all, get, run } = require('./store');
const { SYS, salesAccountForRate } = require('./accounts');
const { validate } = require('./ai');
const { partyKey } = require('./intake');

const c = (n) => Math.round((Number(n) || 0) * 100); // سنتات
const e = (cents) => Math.round(cents) / 100;

function addLine(out, account, cents, side, extra = {}) {
  if (!cents) return;
  // المبالغ السالبة (إشعار دائن) تنقلب إلى الجهة المقابلة
  if (cents < 0) { cents = -cents; side = side === 'D' ? 'C' : 'D'; }
  out.push({ account, debit: side === 'D' ? e(cents) : 0, credit: side === 'C' ? e(cents) : 0, ...extra });
}

// يبني سطور القيد من المستند
function buildLines(doc, accountsMap) {
  const out = [];
  const desc = [doc.party?.name, doc.invoice_number].filter(Boolean).join(' · ');
  let grossCents = 0;
  if (doc.doc_type === 'sales') {
    for (const l of doc.lines) {
      const net = c(l.net), vat = c(l.vat);
      addLine(out, salesAccountForRate(l.vat_rate), net, 'C', { vat_rate: Number(l.vat_rate), vat_code: 'S', description: l.description || desc });
      addLine(out, SYS.vatOutput, vat, 'C', { vat_rate: Number(l.vat_rate), vat_code: 'S', description: desc });
      grossCents += net + vat;
    }
    addLine(out, doc.paid ? SYS.bank : SYS.receivables, grossCents, 'D', { description: desc });
  } else {
    for (const l of doc.lines) {
      const net = c(l.net), vat = c(l.vat);
      const acc = accountsMap[l.account];
      if (!acc) throw new Error(`الحساب ${l.account} غير موجود في دليل الحسابات`);
      const deductible = acc.vat_deductible !== 0;
      addLine(out, l.account, deductible ? net : net + vat, 'D', { vat_rate: Number(l.vat_rate), vat_code: deductible ? 'P' : 'N', description: l.description || desc });
      if (deductible) addLine(out, SYS.vatInput, vat, 'D', { vat_rate: Number(l.vat_rate), vat_code: 'P', description: desc });
      grossCents += net + vat;
    }
    addLine(out, doc.paid ? SYS.bank : SYS.payables, grossCents, 'C', { description: desc });
  }
  const d = out.reduce((s, x) => s + c(x.debit), 0);
  const k = out.reduce((s, x) => s + c(x.credit), 0);
  if (d !== k) throw new Error('القيد غير متوازن');
  return out;
}

function isLocked(db, date) {
  return !!get(db, 'SELECT period FROM locked_periods WHERE period=?', [String(date).slice(0, 7)]);
}

function nextVoucherNumber(db) {
  return (get(db, 'SELECT COALESCE(MAX(number),0)+1 AS n FROM vouchers').n);
}

function audit(db, action, entity, id, before, after) {
  run(db, 'INSERT INTO audit(action,entity,entity_id,before_json,after_json) VALUES(?,?,?,?,?)', [action, entity, id, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null]);
}

class Ledger {
  constructor({ store, folders }) {
    this.store = store;
    this.folders = folders;
    this.afterApprove = null; // (clientId, docId, doc) — مثلاً إنشاء أصول من فاتورة شراء معدات
  }

  accountsMap(db) {
    const m = {};
    for (const a of all(db, 'SELECT * FROM accounts')) m[a.number] = a;
    return m;
  }

  saveDraft(clientId, docId, doc) {
    return this.store.withClient(clientId, (db) => {
      const before = get(db, 'SELECT final_json, extracted_json FROM documents WHERE id=?', [docId]);
      run(db, "UPDATE documents SET final_json=?, doc_type=?, updated_at=datetime('now') WHERE id=? AND status='review'", [JSON.stringify(doc), doc.doc_type, docId]);
      audit(db, 'edit', 'document', docId, JSON.parse(before?.final_json || before?.extracted_json || 'null'), doc);
    });
  }

  approve(clientId, docId, doc) {
    const client = this.store.getClient(clientId);
    const db = this.store.client(clientId);
    const d = get(db, 'SELECT * FROM documents WHERE id=?', [docId]);
    if (!d || d.status !== 'review') throw new Error('المستند ليس بانتظار المراجعة');
    const check = validate(doc, this.store.vatRatesFor(doc.invoice_date));
    if (!check.ok) throw new Error(check.errors.join(' — '));
    if (isLocked(db, doc.invoice_date)) throw new Error(`الفترة ${doc.invoice_date.slice(0, 7)} مقفلة. استخدم تاريخاً في فترة مفتوحة أو افتح الفترة.`);
    const lines = buildLines(doc, this.accountsMap(db));
    const ai = d.extracted_json ? JSON.parse(d.extracted_json) : null;

    const voucherId = this.store.withClient(clientId, (db) => {
      const number = nextVoucherNumber(db);
      const desc = [doc.doc_type === 'sales' ? 'مبيعات' : doc.doc_type === 'expense' ? 'مصروف' : 'مشتريات', doc.party?.name, doc.invoice_number].filter(Boolean).join(' · ');
      const vid = run(db, 'INSERT INTO vouchers(number,date,description,document_id) VALUES(?,?,?,?)', [number, doc.invoice_date, desc, docId]);
      for (const l of lines) run(db, 'INSERT INTO lines(voucher_id,account,debit,credit,vat_rate,vat_code,description) VALUES(?,?,?,?,?,?,?)', [vid, l.account, l.debit, l.credit, l.vat_rate ?? null, l.vat_code ?? null, l.description || '']);
      run(db, "UPDATE documents SET status='approved', final_json=?, doc_type=?, voucher_id=?, updated_at=datetime('now') WHERE id=?", [JSON.stringify(doc), doc.doc_type, vid, docId]);
      // تعلّم: حفظ الحساب ونوع المستند لهذا الطرف
      const key = partyKey(doc.party);
      if (key && doc.doc_type !== 'sales') {
        run(db, "INSERT INTO vendor_rules(party_key,party_name,account,doc_type,paid,updated_at) VALUES(?,?,?,?,?,datetime('now')) ON CONFLICT(party_key) DO UPDATE SET party_name=excluded.party_name, account=excluded.account, doc_type=excluded.doc_type, paid=excluded.paid, updated_at=excluded.updated_at",
          [key, doc.party.name, doc.lines[0]?.account, doc.doc_type, doc.paid ? 1 : 0]);
      }
      audit(db, 'approve', 'document', docId, ai, { voucher: number, doc });
      return vid;
    });

    if (this.afterApprove) { try { this.afterApprove(clientId, docId, doc); } catch (err) { console.error('afterApprove', err); } }
    // نقل الملف إلى تمت المراجعة/العميل/السنة/الشهر/النوع
    if (d.file_path && fs.existsSync(d.file_path)) {
      const dest = this.folders.move(d.file_path, this.folders.doneDir(client.folder, doc.invoice_date, doc.doc_type), this.folders.approvedName(doc));
      this.store.withClient(clientId, (db) => run(db, 'UPDATE documents SET file_path=?, file_name=? WHERE id=?', [dest, path.basename(dest), docId]));
    }
    return voucherId;
  }

  reject(clientId, docId, reason) {
    if (!reason || !String(reason).trim()) throw new Error('اكتب سبب الرفض');
    const client = this.store.getClient(clientId);
    const db = this.store.client(clientId);
    const d = get(db, 'SELECT * FROM documents WHERE id=?', [docId]);
    if (!d || d.status !== 'review') throw new Error('المستند ليس بانتظار المراجعة');
    let dest = d.file_path;
    if (d.file_path && fs.existsSync(d.file_path)) {
      dest = this.folders.move(d.file_path, this.folders.rejectedDir(client.folder));
      fs.writeFileSync(dest + '.سبب_الرفض.txt', String(reason));
    }
    this.store.withClient(clientId, (db) => {
      run(db, "UPDATE documents SET status='rejected', reject_reason=?, file_path=?, updated_at=datetime('now') WHERE id=?", [reason, dest, docId]);
      audit(db, 'reject', 'document', docId, null, { reason });
    });
  }

  // إنشاء مستند يدوي (مع مرفق اختياري يُنسخ إلى بانتظار المراجعة)
  createManual(clientId, doc, attachPath) {
    const client = this.store.getClient(clientId);
    let dest = null, name = null, hash = null;
    if (attachPath) {
      const destDir = this.folders.pendingDir(client.folder);
      fs.mkdirSync(destDir, { recursive: true });
      name = path.basename(attachPath);
      dest = path.join(destDir, `يدوي_${Date.now()}_${name}`);
      fs.copyFileSync(attachPath, dest);
      hash = require('./crypto').sha256(fs.readFileSync(dest));
    }
    return this.store.withClient(clientId, (db) => {
      const id = run(db, "INSERT INTO documents(file_name,file_path,file_hash,source,status,doc_type,final_json) VALUES(?,?,?,'manual','review',?,?)", [dest ? path.basename(dest) : null, dest, hash, doc.doc_type, JSON.stringify(doc)]);
      audit(db, 'manual_create', 'document', id, null, doc);
      return id;
    });
  }

  // قيد عكسي — المستند يعود إلى المراجعة لتصحيحه وإعادة ترحيله
  reverse(clientId, voucherId, date, opts = {}) {
    const db = this.store.client(clientId);
    const v = get(db, 'SELECT * FROM vouchers WHERE id=?', [voucherId]);
    if (!v) throw new Error('القيد غير موجود');
    if (v.reversed_by || v.reversal_of) throw new Error('هذا القيد معكوس مسبقاً أو هو قيد عكسي');
    if (v.document_id && get(db, 'SELECT paid_voucher_id p FROM documents WHERE id=?', [v.document_id])?.p) throw new Error('الفاتورة مربوطة بدفعة بنكية. ألغِ ربط الدفعة أولاً');
    if (get(db, 'SELECT id FROM bank_transactions WHERE voucher_id=?', [v.id])) throw new Error('هذا قيد دفعة بنكية — لا يُعكس من هنا');
    try { if (get(db, 'SELECT id FROM asset_depr WHERE voucher_id=?', [v.id])) throw new Error('هذا قيد إهلاك — ألغِه من تبويب «الأصول»'); } catch (err) { if (!/no such table/.test(err.message)) throw err; }
    try { if (!opts.payroll && get(db, 'SELECT id FROM payslips WHERE voucher_id=?', [v.id])) throw new Error('هذا قيد راتب — ألغِه من تبويب «الرواتب»'); } catch (err) { if (!/no such table/.test(err.message)) throw err; }
    const d = date || new Date().toISOString().slice(0, 10);
    if (isLocked(db, d)) throw new Error(`الفترة ${d.slice(0, 7)} مقفلة`);
    return this.store.withClient(clientId, (db) => {
      const number = nextVoucherNumber(db);
      const rid = run(db, 'INSERT INTO vouchers(number,date,description,document_id,reversal_of) VALUES(?,?,?,?,?)', [number, d, `عكس القيد ${v.number}: ${v.description || ''}`, v.document_id, v.id]);
      for (const l of all(db, 'SELECT * FROM lines WHERE voucher_id=?', [v.id])) {
        run(db, 'INSERT INTO lines(voucher_id,account,debit,credit,vat_rate,vat_code,description) VALUES(?,?,?,?,?,?,?)', [rid, l.account, l.credit, l.debit, l.vat_rate, l.vat_code, 'عكس: ' + (l.description || '')]);
      }
      run(db, 'UPDATE vouchers SET reversed_by=? WHERE id=?', [rid, v.id]);
      if (v.document_id) run(db, "UPDATE documents SET status='review', voucher_id=NULL, updated_at=datetime('now') WHERE id=?", [v.document_id]);
      audit(db, 'reverse', 'voucher', v.id, null, { reversal_number: number, date: d });
      return rid;
    });
  }

  lockPeriod(clientId, period) {
    if (!/^\d{4}-\d{2}$/.test(period)) throw new Error('صيغة الفترة YYYY-MM');
    this.store.withClient(clientId, (db) => {
      run(db, 'INSERT OR IGNORE INTO locked_periods(period) VALUES(?)', [period]);
      audit(db, 'lock_period', 'period', null, null, { period });
    });
  }
  unlockPeriod(clientId, period) {
    this.store.withClient(clientId, (db) => {
      run(db, 'DELETE FROM locked_periods WHERE period=?', [period]);
      audit(db, 'unlock_period', 'period', null, null, { period });
    });
  }

  // ===== التقارير =====
  _balances(db, from, to) {
    return all(db, `SELECT a.number, a.name_fi, a.name_ar, a.type,
        COALESCE(SUM(l.debit),0) AS debit, COALESCE(SUM(l.credit),0) AS credit
      FROM accounts a JOIN lines l ON l.account=a.number JOIN vouchers v ON v.id=l.voucher_id
      WHERE v.date>=? AND v.date<=? GROUP BY a.number ORDER BY a.number`, [from, to]);
  }

  trialBalance(clientId, from, to) {
    const rows = this._balances(this.store.client(clientId), from, to).map((r) => ({ ...r, debit: e(c(r.debit)), credit: e(c(r.credit)), balance: e(c(r.debit) - c(r.credit)) }));
    const tot = rows.reduce((s, r) => ({ debit: s.debit + c(r.debit), credit: s.credit + c(r.credit) }), { debit: 0, credit: 0 });
    return { rows, totals: { debit: e(tot.debit), credit: e(tot.credit) }, balanced: tot.debit === tot.credit };
  }

  profitLoss(clientId, from, to) {
    const rows = this._balances(this.store.client(clientId), from, to).filter((r) => r.type === 'revenue' || r.type === 'expense');
    const revenue = rows.filter((r) => r.type === 'revenue').map((r) => ({ ...r, amount: e(c(r.credit) - c(r.debit)) }));
    const expenses = rows.filter((r) => r.type === 'expense').map((r) => ({ ...r, amount: e(c(r.debit) - c(r.credit)) }));
    const rt = revenue.reduce((s, r) => s + c(r.amount), 0);
    const et = expenses.reduce((s, r) => s + c(r.amount), 0);
    return { revenue, expenses, totalRevenue: e(rt), totalExpenses: e(et), result: e(rt - et) };
  }

  balanceSheet(clientId, asOf) {
    const rows = this._balances(this.store.client(clientId), '0000-01-01', asOf);
    const pick = (t, sign) => rows.filter((r) => r.type === t).map((r) => ({ ...r, amount: e(sign * (c(r.debit) - c(r.credit))) }));
    const assets = pick('asset', 1), liabilities = pick('liability', -1), equity = pick('equity', -1);
    // ربح السنة الحالية منفصل عن أرباح السنوات السابقة
    const yearStart = String(asOf).slice(0, 4) + '-01-01';
    const pl = (from, to) => this._balances(this.store.client(clientId), from, to).filter((r) => r.type === 'revenue' || r.type === 'expense').reduce((s, r) => s + c(r.credit) - c(r.debit), 0);
    const profit = pl(yearStart, asOf);
    const prior = pl('0000-01-01', String(Number(yearStart.slice(0, 4)) - 1) + '-12-31');
    const sum = (a) => a.reduce((s, r) => s + c(r.amount), 0);
    const ta = sum(assets), tl = sum(liabilities), te = sum(equity) + profit + prior;
    return { assets, liabilities, equity, periodResult: e(profit), priorResult: e(prior), totalAssets: e(ta), totalLiabilities: e(tl), totalEquity: e(te), balanced: ta === tl + te };
  }

  // ملخص ALV للإقرار في OmaVero
  vatSummary(clientId, from, to) {
    const db = this.store.client(clientId);
    const q = (sql) => all(db, sql + ' AND v.date>=? AND v.date<=? GROUP BY l.vat_rate ORDER BY l.vat_rate DESC', [from, to]);
    const salesBase = q(`SELECT l.vat_rate AS rate, SUM(l.credit-l.debit) AS amount FROM lines l JOIN vouchers v ON v.id=l.voucher_id JOIN accounts a ON a.number=l.account WHERE a.type='revenue' AND l.vat_code='S'`);
    const salesTax = q(`SELECT l.vat_rate AS rate, SUM(l.credit-l.debit) AS amount FROM lines l JOIN vouchers v ON v.id=l.voucher_id WHERE l.account='${SYS.vatOutput}'`);
    const purchBase = q(`SELECT l.vat_rate AS rate, SUM(l.debit-l.credit) AS amount FROM lines l JOIN vouchers v ON v.id=l.voucher_id JOIN accounts a ON a.number=l.account WHERE a.type IN ('expense','asset') AND l.vat_code='P' AND l.account!='${SYS.vatInput}'`);
    const input = get(db, `SELECT COALESCE(SUM(l.debit-l.credit),0) AS amount FROM lines l JOIN vouchers v ON v.id=l.voucher_id WHERE l.account='${SYS.vatInput}' AND v.date>=? AND v.date<=?`, [from, to]).amount;
    const byRate = {};
    for (const r of salesBase) (byRate[r.rate] ||= { rate: r.rate, base: 0, tax: 0 }).base = e(c(r.amount));
    for (const r of salesTax) (byRate[r.rate] ||= { rate: r.rate, base: 0, tax: 0 }).tax = e(c(r.amount));
    const sales = Object.values(byRate).sort((a, b) => b.rate - a.rate);
    const outputTotal = sales.reduce((s, r) => s + c(r.tax), 0);
    return {
      sales,
      purchases: purchBase.map((r) => ({ rate: r.rate, base: e(c(r.amount)) })),
      outputTax: e(outputTotal),
      deductibleTax: e(c(input)),
      payable: e(outputTotal - c(input)),
    };
  }

  dashboard() {
    const month = new Date().toISOString().slice(0, 7);
    return this.store.listClients().map((cl) => {
      const db = this.store.client(cl.id);
      const cnt = (s) => get(db, 'SELECT COUNT(*) n FROM documents WHERE status=?', [s]).n;
      const last = get(db, 'SELECT MAX(received_at) d FROM documents').d;
      const pl = this.profitLoss(cl.id, month + '-01', month + '-31');
      const total = get(db, 'SELECT COUNT(*) n FROM documents').n;
      const chases = get(db, 'SELECT COUNT(*) n, MAX(ts) last FROM chase_log');
      const thisTarget = (() => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth() - 1, 1)).toISOString().slice(0, 7); })();
      const chasedNow = get(db, 'SELECT COUNT(*) n FROM chase_log WHERE target_month=?', [thisTarget]).n;
      return { id: cl.id, name: cl.name, color: cl.color, submitted: total, review: cnt('review'), rejected: cnt('rejected'), approved: cnt('approved'),
        chases: chases.n, lastChase: chases.last, chasedThisPeriod: chasedNow, lastDoc: last, monthRevenue: pl.totalRevenue, monthExpenses: pl.totalExpenses };
    });
  }
}

module.exports = { Ledger, buildLines };
