// الأصول الثابتة والإهلاك (Käyttöomaisuus ja poistot)
// الآلات والمعدات: حتى 25% سنوياً من الرصيد المتبقي (menojäännös)، ويُشطب الرصيد كله إذا كان 1200 € أو أقل
const { all, get, run } = require('./store');

const DEPR_ACCOUNT = '6800';
const SMALL_LIMIT = 1200; // pienhankinta وحد شطب الرصيد المتبقي

// فئات الأصول: الحساب، الطريقة، النسبة أو عدد السنوات
const CATEGORIES = {
  machinery: { ar: 'آلات ومعدات وأثاث', fi: 'Koneet ja kalusto', account: '1100', method: 'declining', rate: 25 },
  building_shop: { ar: 'مبنى تجاري / مستودع', fi: 'Myymälä- ja varastorakennukset', account: '1050', method: 'declining', rate: 7 },
  building_office: { ar: 'مبنى مكتبي / سكني', fi: 'Toimisto- ja asuinrakennukset', account: '1050', method: 'declining', rate: 4 },
  intangible: { ar: 'أصول غير ملموسة (برامج، حقوق)', fi: 'Aineettomat oikeudet', account: '1000', method: 'straight', years: 5 },
};
const ACCOUNT_CATEGORY = { '1100': 'machinery', '1050': 'building_shop', '1000': 'intangible' };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, category TEXT NOT NULL, account TEXT NOT NULL,
  acquired TEXT NOT NULL, cost REAL NOT NULL,
  method TEXT NOT NULL, rate REAL, years INTEGER,
  document_id INTEGER, disposed TEXT, note TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS asset_depr (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL, year TEXT NOT NULL, amount REAL NOT NULL, voucher_id INTEGER,
  UNIQUE(asset_id, year)
);`;

const c = (n) => Math.round((Number(n) || 0) * 100);
const e = (n) => Math.round(n) / 100 || 0; // بلا -0

class Assets {
  constructor({ store, ledger }) {
    this.store = store;
    this.ledger = ledger;
  }

  _db(clientId) {
    const db = this.store.client(clientId);
    db.exec(SCHEMA);
    return db;
  }

  add(clientId, a) {
    const cat = CATEGORIES[a.category];
    if (!cat) throw new Error('فئة الأصل غير معروفة');
    if (!String(a.name || '').trim()) throw new Error('اسم الأصل مطلوب');
    if (!(Number(a.cost) > 0)) throw new Error('التكلفة يجب أن تكون أكبر من صفر');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a.acquired || '')) throw new Error('تاريخ الشراء غير صحيح');
    const rate = cat.method === 'declining' ? Math.min(Number(a.rate ?? cat.rate), cat.rate) : null;
    const years = cat.method === 'straight' ? Math.max(1, Math.min(10, Number(a.years || cat.years))) : null;
    this._db(clientId);
    return this.store.withClient(clientId, (db) => {
      const id = run(db, 'INSERT INTO assets(name,category,account,acquired,cost,method,rate,years,document_id,note) VALUES(?,?,?,?,?,?,?,?,?,?)',
        [a.name.trim(), a.category, a.account || cat.account, a.acquired, e(c(a.cost)), cat.method, rate, years, a.document_id || null, a.note || null]);
      run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('asset_add','asset',?,?)", [id, JSON.stringify(a)]);
      return id;
    });
  }

  // يُستدعى بعد ترحيل فاتورة: السطور على حسابات الأصول تصبح أصولاً
  fromDocument(clientId, docId, doc) {
    const ids = [];
    for (const l of doc.lines || []) {
      const category = ACCOUNT_CATEGORY[l.account];
      if (!category || !(Number(l.net) > 0)) continue;
      ids.push(this.add(clientId, { name: l.description || doc.party?.name || 'أصل', category, account: l.account, acquired: doc.invoice_date, cost: l.net, document_id: docId }));
    }
    return ids;
  }

  list(clientId, asOf = new Date().toISOString().slice(0, 10)) {
    const db = this._db(clientId);
    return all(db, 'SELECT * FROM assets ORDER BY acquired, id').map((a) => {
      const dep = all(db, 'SELECT year, amount FROM asset_depr WHERE asset_id=? ORDER BY year', [a.id]);
      const total = dep.filter((d) => d.year <= asOf.slice(0, 4)).reduce((s, d) => s + c(d.amount), 0);
      return { ...a, depreciation: dep, accumulated: e(total), bookValue: e(c(a.cost) - total), cat: CATEGORIES[a.category] };
    });
  }

  // حساب إهلاك سنة دون ترحيل (معاينة)
  preview(clientId, year) {
    const y = String(year);
    const end = `${y}-12-31`;
    const db = this._db(clientId);
    const items = [];
    const assets = this.list(clientId, `${Number(y) - 1}-12-31`).filter((a) => a.acquired <= end && !a.disposed);
    const done = new Set(all(db, 'SELECT asset_id FROM asset_depr WHERE year=?', [y]).map((r) => r.asset_id));
    // مجموعة الآلات والمعدات تُعامل ككتلة واحدة: إذا كان رصيدها 1200 € أو أقل يُشطب كله
    const mach = assets.filter((a) => a.category === 'machinery' && !done.has(a.id) && a.bookValue > 0);
    const machTotal = mach.reduce((s, a) => s + c(a.bookValue), 0);
    const writeOffAll = machTotal > 0 && machTotal <= SMALL_LIMIT * 100;
    for (const a of assets) {
      if (done.has(a.id) || a.bookValue <= 0) continue;
      let amount;
      let rule;
      if (a.method === 'declining') {
        if (a.category === 'machinery' && writeOffAll) { amount = c(a.bookValue); rule = `شطب كامل (رصيد الآلات ${e(machTotal)} € ≤ 1200 €)`; }
        else { amount = Math.round((c(a.bookValue) * a.rate) / 100); rule = `${a.rate}% من الرصيد المتبقي`; }
      } else {
        amount = Math.min(c(a.bookValue), Math.round(c(a.cost) / a.years));
        rule = `قسط ثابت على ${a.years} سنوات`;
      }
      if (amount > 0) items.push({ assetId: a.id, name: a.name, account: a.account, before: a.bookValue, amount: e(amount), after: e(c(a.bookValue) - amount), rule });
    }
    return { year: y, date: end, items, total: e(items.reduce((s, i) => s + c(i.amount), 0)), alreadyRun: done.size > 0 };
  }

  // ترحيل إهلاك السنة: من حـ/ 6800 الإهلاك إلى حـ/ الأصل (الطريقة الفنلندية: يُخفّض الأصل مباشرة)
  run(clientId, year) {
    const p = this.preview(clientId, year);
    if (!p.items.length) throw new Error('لا يوجد إهلاك لهذه السنة');
    const db = this._db(clientId);
    if (get(db, 'SELECT period FROM locked_periods WHERE period=?', [`${p.year}-12`])) throw new Error(`الفترة ${p.year}-12 مقفلة`);
    if (!get(db, 'SELECT number FROM accounts WHERE number=?', [DEPR_ACCOUNT])) throw new Error('حساب الإهلاك 6800 غير موجود');
    return this.store.withClient(clientId, (db) => {
      const number = get(db, 'SELECT COALESCE(MAX(number),0)+1 n FROM vouchers').n;
      const vid = run(db, 'INSERT INTO vouchers(number,date,description) VALUES(?,?,?)', [number, p.date, `Poistot ${p.year} — إهلاك السنة`]);
      for (const i of p.items) {
        run(db, 'INSERT INTO lines(voucher_id,account,debit,credit,description) VALUES(?,?,?,?,?)', [vid, DEPR_ACCOUNT, i.amount, 0, `Poisto: ${i.name}`]);
        run(db, 'INSERT INTO lines(voucher_id,account,debit,credit,description) VALUES(?,?,?,?,?)', [vid, i.account, 0, i.amount, `Poisto: ${i.name}`]);
        run(db, 'INSERT INTO asset_depr(asset_id,year,amount,voucher_id) VALUES(?,?,?,?)', [i.assetId, p.year, i.amount, vid]);
      }
      run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('depreciation_run','voucher',?,?)", [vid, JSON.stringify({ year: p.year, total: p.total })]);
      return { voucherId: vid, number, total: p.total };
    });
  }

  // إلغاء إهلاك سنة: قيد عكسي وحذف سجلات الإهلاك
  undo(clientId, year) {
    const db = this._db(clientId);
    const vs = all(db, 'SELECT DISTINCT voucher_id v FROM asset_depr WHERE year=?', [String(year)]);
    if (!vs.length) throw new Error('لا يوجد إهلاك مرحّل لهذه السنة');
    const d = `${year}-12-31`;
    if (get(db, 'SELECT period FROM locked_periods WHERE period=?', [`${year}-12`])) throw new Error(`الفترة ${year}-12 مقفلة`);
    return this.store.withClient(clientId, (db) => {
      const out = [];
      for (const { v } of vs) {
        const voucher = get(db, 'SELECT * FROM vouchers WHERE id=?', [v]);
        const number = get(db, 'SELECT COALESCE(MAX(number),0)+1 n FROM vouchers').n;
        const rid = run(db, 'INSERT INTO vouchers(number,date,description,reversal_of) VALUES(?,?,?,?)', [number, d, `عكس القيد ${voucher.number}: ${voucher.description}`, voucher.id]);
        for (const l of all(db, 'SELECT * FROM lines WHERE voucher_id=?', [voucher.id])) run(db, 'INSERT INTO lines(voucher_id,account,debit,credit,description) VALUES(?,?,?,?,?)', [rid, l.account, l.credit, l.debit, 'عكس: ' + l.description]);
        run(db, 'UPDATE vouchers SET reversed_by=? WHERE id=?', [rid, voucher.id]);
        out.push(rid);
      }
      run(db, 'DELETE FROM asset_depr WHERE year=?', [String(year)]);
      run(db, "INSERT INTO audit(action,entity,after_json) VALUES('depreciation_undo','year',?)", [JSON.stringify({ year, vouchers: out.length })]);
      return out;
    });
  }

  // مطابقة سجل الأصول مع أرصدة حساباتها في الدفاتر
  reconcile(clientId, asOf = new Date().toISOString().slice(0, 10)) {
    const db = this._db(clientId);
    const reg = {};
    for (const a of this.list(clientId, asOf)) if (!a.disposed && a.acquired <= asOf) reg[a.account] = (reg[a.account] || 0) + c(a.bookValue);
    const out = [];
    for (const acc of new Set([...Object.keys(reg), ...Object.keys(ACCOUNT_CATEGORY)])) {
      const r = get(db, 'SELECT COALESCE(SUM(l.debit),0)-COALESCE(SUM(l.credit),0) b FROM lines l JOIN vouchers v ON v.id=l.voucher_id WHERE l.account=? AND v.date<=?', [acc, asOf]);
      const books = c(r.b), register = reg[acc] || 0;
      if (books !== 0 || register !== 0) out.push({ account: acc, books: e(books), register: e(register), diff: e(books - register), ok: books === register });
    }
    return out;
  }

  dispose(clientId, id, date) {
    this._db(clientId);
    this.store.withClient(clientId, (db) => {
      run(db, 'UPDATE assets SET disposed=? WHERE id=?', [date, id]);
      run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('asset_dispose','asset',?,?)", [id, JSON.stringify({ date })]);
    });
  }
}

module.exports = { Assets, CATEGORIES, ACCOUNT_CATEGORY, SMALL_LIMIT, DEPR_ACCOUNT };
