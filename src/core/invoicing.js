// إصدار فواتير المبيعات للعملاء: رقم تلقائي، viite فنلندي، شيفرة افتراضية، PDF، ترحيل
const { all, get, run } = require('./store');
const { emptyDoc } = require('./ai');

const c = (n) => Math.round((Number(n) || 0) * 100);
const e = (n) => Math.round(n) / 100 || 0; // بلا -0

// الرقم المرجعي الفنلندي: أوزان 7-3-1 من اليمين
function viite(base) {
  const digits = String(base).replace(/\D/g, '').replace(/^0+/, '');
  const b = digits.length < 3 ? digits.padStart(3, '1') : digits.slice(-19);
  const w = [7, 3, 1];
  let s = 0;
  [...b].reverse().forEach((d, i) => { s += Number(d) * w[i % 3]; });
  return b + ((10 - (s % 10)) % 10);
}
const formatViite = (v) => String(v).replace(/(\d)(?=(\d{5})+$)/g, '$1 ');
function validViite(v) {
  const d = String(v).replace(/\s/g, '');
  return /^\d{4,20}$/.test(d) && viite(d.slice(0, -1)) === d;
}

// الشيفرة الافتراضية (virtuaaliviivakoodi) الإصدار 4
function virtualBarcode({ iban, amount, reference, due }) {
  const ib = String(iban || '').replace(/\s/g, '').toUpperCase();
  if (!/^FI\d{16}$/.test(ib)) return null;
  const cents = c(amount);
  if (cents <= 0 || cents > 99999999) return null;
  const ref = String(reference || '').replace(/\D/g, '');
  if (!ref || ref.length > 20) return null;
  const [y, m, d] = String(due || '').split('-');
  const dueStr = y ? y.slice(2) + m + d : '000000';
  return '4' + ib.slice(2) + String(Math.floor(cents / 100)).padStart(6, '0') + String(cents % 100).padStart(2, '0') + '000' + ref.padStart(20, '0') + dueStr;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, y_tunnus TEXT, address TEXT, email TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);`;

class Invoicing {
  constructor({ store, ledger }) { this.store = store; this.ledger = ledger; }

  _db(clientId) { const db = this.store.client(clientId); db.exec(SCHEMA); return db; }

  customers(clientId) { return all(this._db(clientId), 'SELECT * FROM customers ORDER BY name'); }

  nextNumber(clientId) {
    const db = this._db(clientId);
    const client = this.store.getClient(clientId);
    const nums = all(db, "SELECT final_json FROM documents WHERE doc_type='sales' AND final_json IS NOT NULL").map((d) => Number(JSON.parse(d.final_json).invoice_number)).filter((n) => Number.isInteger(n));
    return Math.max(Number(client.invoice_start) || 1000, ...nums.map((n) => n + 1));
  }

  // يبني مستند المبيعات من نموذج الفاتورة
  build(clientId, f) {
    const client = this.store.getClient(clientId);
    if (!String(f.customer?.name || '').trim()) throw new Error('اسم المشتري مطلوب');
    const items = (f.items || []).filter((i) => String(i.description || '').trim() && Number(i.qty) && Number(i.price));
    if (!items.length) throw new Error('أضف سطراً واحداً على الأقل بوصف وكمية وسعر');
    const number = Number(f.number) || this.nextNumber(clientId);
    const date = f.date || new Date().toISOString().slice(0, 10);
    const days = Number(f.paymentDays ?? client.payment_days ?? 14);
    const due = f.creditOf ? date : new Date(Date.parse(date + 'T00:00:00Z') + days * 864e5).toISOString().slice(0, 10);
    // تجميع حسب نسبة الضريبة
    const byRate = {};
    const rows = items.map((i) => {
      const net = Math.round(Number(i.qty) * c(i.price));
      const vat = Math.round((net * Number(i.vat_rate)) / 100);
      const r = (byRate[i.vat_rate] ||= { net: 0, vat: 0 });
      r.net += net; r.vat += vat;
      return { description: i.description.trim(), qty: Number(i.qty), unit: i.unit || 'kpl', price: e(c(i.price)), vat_rate: Number(i.vat_rate), net: e(net), vat: e(vat), gross: e(net + vat) };
    });
    const lines = Object.entries(byRate).map(([rate, v]) => ({ description: `Myynti ALV ${rate} %`, account: null, net: e(v.net), vat_rate: Number(rate), vat: e(v.vat) }));
    const net = Object.values(byRate).reduce((s, v) => s + v.net, 0);
    const vat = Object.values(byRate).reduce((s, v) => s + v.vat, 0);
    const ref = viite(number);
    const doc = {
      ...emptyDoc('sales'),
      doc_type: 'sales', paid: false,
      party: { name: f.customer.name.trim(), y_tunnus: f.customer.y_tunnus || '', vat_number: '' },
      invoice_number: String(number), invoice_date: date, due_date: due,
      iban: client.iban || '', reference: ref,
      lines, totals: { net: e(net), vat: e(vat), gross: e(net + vat) },
      notes: f.creditOf ? `إشعار دائن للفاتورة ${f.creditOf}${f.reason ? ' — ' + f.reason : ''}` : 'فاتورة مبيعات صادرة من Kirjuri',
      items: rows,
      ...(f.creditOf ? { credit_of: String(f.creditOf), credit_reason: f.reason || '' } : {}),
    };
    return { doc, rows, client, customer: f.customer, extra: { address: f.customer.address || '', email: f.customer.email || '', info: f.info || '' } };
  }

  // يحفظ المشتري، ينشئ المستند ويرحّله مباشرة
  issue(clientId, f, pdfPath) {
    const b = this.build(clientId, f);
    const db = this._db(clientId);
    const dup = all(db, "SELECT final_json FROM documents WHERE doc_type='sales' AND status!='rejected' AND final_json IS NOT NULL").some((d) => JSON.parse(d.final_json).invoice_number === b.doc.invoice_number);
    if (dup) throw new Error(`رقم الفاتورة ${b.doc.invoice_number} مستخدم مسبقاً`);
    this.store.withClient(clientId, (db) => {
      const cu = f.customer;
      const ex = get(db, 'SELECT id FROM customers WHERE name=?', [cu.name.trim()]);
      if (ex) run(db, 'UPDATE customers SET y_tunnus=?, address=?, email=? WHERE id=?', [cu.y_tunnus || '', cu.address || '', cu.email || '', ex.id]);
      else run(db, 'INSERT INTO customers(name,y_tunnus,address,email) VALUES(?,?,?,?)', [cu.name.trim(), cu.y_tunnus || '', cu.address || '', cu.email || '']);
    });
    const docId = this.ledger.createManual(clientId, b.doc, pdfPath || null);
    this.store.withClient(clientId, (db) => run(db, "UPDATE documents SET source='issued' WHERE id=?", [docId]));
    const voucherId = this.ledger.approve(clientId, docId, b.doc);
    const d = get(this.store.client(clientId), 'SELECT file_path FROM documents WHERE id=?', [docId]);
    return { docId, voucherId, number: b.doc.invoice_number, file: d.file_path, build: b };
  }

  // إشعار دائن كامل لفاتورة صادرة (Hyvityslasku): فاتورة جديدة بمبالغ سالبة
  creditForm(clientId, docId, { reason, date } = {}) {
    const db = this._db(clientId);
    const d = get(db, "SELECT * FROM documents WHERE id=? AND source='issued' AND status='approved'", [docId]);
    if (!d) throw new Error('الفاتورة غير موجودة أو ليست فاتورة صادرة مرحّلة');
    const orig = JSON.parse(d.final_json);
    if (orig.credit_of) throw new Error('هذا إشعار دائن، لا يُلغى بإشعار آخر');
    if (orig.credited_by) throw new Error(`الفاتورة أُلغيت مسبقاً بالإشعار ${orig.credited_by}`);
    const cu = get(db, 'SELECT * FROM customers WHERE name=?', [orig.party.name]) || {};
    const items = (orig.items && orig.items.length ? orig.items : orig.lines.map((l) => ({ description: l.description, qty: 1, unit: 'kpl', price: l.net, vat_rate: l.vat_rate })))
      .map((i) => ({ description: i.description, qty: -Math.abs(Number(i.qty)), unit: i.unit || 'kpl', price: Math.abs(Number(i.price)), vat_rate: Number(i.vat_rate) }));
    return { date: date || new Date().toISOString().slice(0, 10), customer: { name: orig.party.name, y_tunnus: orig.party.y_tunnus || cu.y_tunnus || '', address: cu.address || '', email: cu.email || '' }, items, creditOf: orig.invoice_number, reason: reason || '', originalId: docId };
  }

  credit(clientId, docId, opts, pdfPath) {
    const form = this.creditForm(clientId, docId, opts);
    const r = this.issue(clientId, form, pdfPath);
    this.store.withClient(clientId, (db) => {
      const d = get(db, 'SELECT final_json FROM documents WHERE id=?', [docId]);
      const orig = JSON.parse(d.final_json);
      orig.credited_by = r.number;
      run(db, 'UPDATE documents SET final_json=? WHERE id=?', [JSON.stringify(orig), docId]);
      run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('credit_note','document',?,?)", [docId, JSON.stringify({ credit: r.number, reason: form.reason })]);
    });
    return r;
  }

  issued(clientId) {
    return all(this._db(clientId), "SELECT id, status, file_path, final_json, paid_voucher_id FROM documents WHERE source='issued' ORDER BY id DESC")
      .map((d) => ({ id: d.id, status: d.status, file: d.file_path, paid: !!d.paid_voucher_id, doc: JSON.parse(d.final_json) }));
  }
}

// ===== قالب الفاتورة (فنلندي/إنجليزي) =====
const fmt = (n) => Number(n).toLocaleString('fi-FI', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const h = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const fiDate = (d) => { const [y, m, dd] = String(d).split('-'); return `${Number(dd)}.${Number(m)}.${y}`; };

function invoiceHtml(b) {
  const { doc, rows, client, extra } = b;
  const code = virtualBarcode({ iban: client.iban, amount: doc.totals.gross, reference: doc.reference, due: doc.due_date });
  return `<!DOCTYPE html><html lang="fi"><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 16mm 16mm; } body { font-family: Arial, Helvetica, sans-serif; font-size: 10pt; color: #111; }
    .top { display: flex; justify-content: space-between; } h1 { font-size: 20pt; margin: 0; letter-spacing: 1px; }
    .meta td { padding: 1mm 3mm 1mm 0; } .meta td:first-child { color: #555; }
    .box { margin: 10mm 0 8mm; } table.items { width: 100%; border-collapse: collapse; }
    .items th { text-align: left; border-bottom: 1px solid #333; font-size: 9pt; padding: 2mm 1mm; } .items td { padding: 1.6mm 1mm; border-bottom: 1px solid #ddd; }
    .r { text-align: right; } .tot { margin-top: 5mm; margin-left: auto; width: 80mm; } .tot td { padding: 1mm; } .tot tr.g td { font-weight: bold; font-size: 12pt; border-top: 1px solid #333; }
    .pay { margin-top: 12mm; border: 1px solid #333; padding: 4mm; display: grid; grid-template-columns: 1fr 1fr; gap: 2mm 8mm; }
    .pay div span { display: block; font-size: 8pt; color: #555; } .code { margin-top: 3mm; font-family: monospace; font-size: 9pt; word-break: break-all; }
    .foot { position: fixed; bottom: 0; font-size: 8pt; color: #555; width: 100%; border-top: 1px solid #ccc; padding-top: 2mm; }
  </style></head><body>
  <div class="top"><div><b style="font-size:13pt">${h(client.name)}</b><br>${h(client.address || '').replace(/\n/g, '<br>')}<br>Y-tunnus ${h(client.y_tunnus || '')}</div>
    <div><h1>${doc.credit_of ? 'HYVITYSLASKU' : 'LASKU'}</h1><div class="small">${doc.credit_of ? 'CREDIT NOTE' : 'INVOICE'}</div>
    <table class="meta"><tr><td>Laskun numero</td><td><b>${h(doc.invoice_number)}</b></td></tr><tr><td>Päiväys</td><td>${fiDate(doc.invoice_date)}</td></tr>
    ${doc.credit_of ? `<tr><td>Hyvitettävä lasku</td><td><b>${h(doc.credit_of)}</b></td></tr>` : `<tr><td>Eräpäivä</td><td><b>${fiDate(doc.due_date)}</b></td></tr><tr><td>Viitenumero</td><td>${formatViite(doc.reference)}</td></tr>
    <tr><td>Viivästyskorko</td><td>korkolain mukaan</td></tr>`}</table></div></div>
  <div class="box"><b>${h(doc.party.name)}</b><br>${h(extra.address).replace(/\n/g, '<br>')}${doc.party.y_tunnus ? `<br>Y-tunnus ${h(doc.party.y_tunnus)}` : ''}</div>
  ${extra.info ? `<p>${h(extra.info)}</p>` : ''}
  <table class="items"><tr><th>Kuvaus</th><th class="r">Määrä</th><th class="r">À-hinta</th><th class="r">ALV %</th><th class="r">Veroton</th><th class="r">Yhteensä</th></tr>
    ${rows.map((r) => `<tr><td>${h(r.description)}</td><td class="r">${r.qty} ${h(r.unit)}</td><td class="r">${fmt(r.price)}</td><td class="r">${r.vat_rate}</td><td class="r">${fmt(r.net)}</td><td class="r">${fmt(r.gross)}</td></tr>`).join('')}</table>
  <table class="tot"><tr><td>Veroton yhteensä</td><td class="r">${fmt(doc.totals.net)} €</td></tr>
    ${doc.lines.map((l) => `<tr><td>ALV ${l.vat_rate} %</td><td class="r">${fmt(l.vat)} €</td></tr>`).join('')}
    <tr class="g"><td>${doc.credit_of ? 'Hyvitys yhteensä' : 'Maksettava yhteensä'}</td><td class="r">${fmt(doc.totals.gross)} €</td></tr></table>
  ${doc.credit_of
    ? `<p style="margin-top:10mm">Hyvitys laskusta ${h(doc.credit_of)}${doc.credit_reason ? ': ' + h(doc.credit_reason) : ''}. Tätä hyvityslaskua ei makseta. Hyvitys vähennetään avoimesta saldosta tai palautetaan tilillenne.</p>`
    : `<div class="pay"><div><span>Saajan tilinumero (IBAN)</span>${h(String(client.iban || '—').replace(/(.{4})(?=.)/g, '$1 '))}${client.bic ? ` · BIC ${h(client.bic)}` : ''}</div><div><span>Saaja</span>${h(client.name)}</div>
    <div><span>Viitenumero</span>${formatViite(doc.reference)}</div><div><span>Eräpäivä / Euro</span>${fiDate(doc.due_date)} · ${fmt(doc.totals.gross)} €</div></div>`}
  ${code ? `<div class="code">Virtuaaliviivakoodi: ${code}</div>` : ''}
  <div class="foot">${h(client.name)} · Y-tunnus ${h(client.y_tunnus || '')} · ${h(client.iban || '')}</div>
  </body></html>`;
}

module.exports = { Invoicing, viite, validViite, formatViite, virtualBarcode, invoiceHtml };
