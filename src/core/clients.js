// إضافة العملاء وتعديلهم — كل عميل يحصل على مجلد وارد وملف قاعدة بيانات خاص
const { get, run } = require('./store');
const { safeName } = require('./folders');

const COLORS = ['#2f6fdf', '#d9480f', '#2b8a3e', '#7048e8', '#c2255c', '#0b7285', '#e67700', '#5c940d'];
const Y_RE = /^\d{7}-\d$/;
const FIELDS = ['name', 'y_tunnus', 'legal_form', 'vat_period', 'emails', 'doc_deadline_day', 'language', 'contact_name', 'auto_chase', 'address', 'iban', 'bic', 'payment_days', 'invoice_start'];

function ibanOk(iban) {
  const s = iban.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const r = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (ch) => String(ch.charCodeAt(0) - 55));
  let m = 0;
  for (const d of r) m = (m * 10 + Number(d)) % 97;
  return m === 1;
}

function saveClient(store, folders, data) {
  const name = String(data.name || '').trim();
  if (!name) throw new Error('اسم العميل مطلوب');
  const y = String(data.y_tunnus || '').trim();
  if (y && !Y_RE.test(y)) throw new Error('صيغة Y-tunnus غير صحيحة (مثال: 1234567-8)');
  const emails = String(data.emails || '').split(/[,;\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
  for (const em of emails) if (!/^(@[\w.-]+\.[a-z]{2,}|[^@\s]+@[\w.-]+\.[a-z]{2,})$/i.test(em)) throw new Error(`عنوان إيميل غير صحيح: ${em}`);
  const iban = String(data.iban || '').replace(/\s/g, '').toUpperCase();
  if (iban && !ibanOk(iban)) throw new Error('رقم IBAN غير صحيح');
  const old = data.id ? store.getClient(data.id) || {} : {};
  const v = {
    name, y_tunnus: y,
    legal_form: data.legal_form || old.legal_form || 'Oy',
    vat_period: data.vat_period || old.vat_period || 'month',
    emails: emails.join(', '),
    doc_deadline_day: Number(data.doc_deadline_day) || 5,
    language: ['ar', 'fi', 'en'].includes(data.language) ? data.language : old.language || 'fi',
    contact_name: String(data.contact_name ?? old.contact_name ?? '').trim(),
    auto_chase: data.auto_chase ? 1 : 0,
    address: String(data.address ?? old.address ?? '').trim(),
    iban, bic: String(data.bic ?? old.bic ?? '').trim().toUpperCase(),
    payment_days: Number(data.payment_days) || old.payment_days || 14,
    invoice_start: Number(data.invoice_start) || old.invoice_start || 1000,
  };
  const vals = FIELDS.map((f) => v[f]);

  if (data.id) {
    store.withMaster((db) => run(db, `UPDATE clients SET ${FIELDS.map((f) => f + '=?').join(', ')} WHERE id=?`, [...vals, data.id]));
    store.masterAudit(data.id, 'client_update', name);
    return Number(data.id);
  }
  if (y && get(store.master, 'SELECT id FROM clients WHERE y_tunnus=? AND active=1', [y])) throw new Error('يوجد عميل بنفس Y-tunnus');
  let folder = safeName(name, 40);
  let i = 2;
  while (get(store.master, 'SELECT id FROM clients WHERE folder=?', [folder])) folder = `${safeName(name, 40)}_${i++}`;
  const count = store.listClients().length;
  const id = store.withMaster((db) => run(db, `INSERT INTO clients(${FIELDS.join(',')},folder,color) VALUES(${FIELDS.map(() => '?').join(',')},?,?)`, [...vals, folder, COLORS[count % COLORS.length]]));
  store.client(id);
  folders.ensureClient(folder);
  store.masterAudit(id, 'client_create', name);
  return id;
}

module.exports = { saveClient, ibanOk };
