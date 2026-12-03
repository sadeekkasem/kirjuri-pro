// هيكل قاعدة البيانات الرئيسية وقاعدة بيانات كل عميل
const { DEFAULT_ACCOUNTS } = require('./accounts');

const MASTER_SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  y_tunnus TEXT,
  legal_form TEXT DEFAULT 'Oy',
  vat_period TEXT DEFAULT 'month',
  emails TEXT DEFAULT '',
  folder TEXT NOT NULL UNIQUE,
  color TEXT DEFAULT '#2f6fdf',
  doc_deadline_day INTEGER DEFAULT 5,
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS unassigned (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name TEXT, file_path TEXT, file_hash TEXT,
  received_at TEXT DEFAULT (datetime('now')),
  extracted_json TEXT, error TEXT,
  status TEXT DEFAULT 'open'
);
CREATE TABLE IF NOT EXISTS vat_rates (
  rate REAL NOT NULL, label TEXT,
  valid_from TEXT NOT NULL, valid_to TEXT,
  PRIMARY KEY (rate, valid_from)
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT DEFAULT (datetime('now')), client_id INTEGER,
  action TEXT, detail TEXT
);
CREATE TABLE IF NOT EXISTS email_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT UNIQUE, from_addr TEXT, subject TEXT,
  received_at TEXT DEFAULT (datetime('now')),
  client_id INTEGER, files TEXT, note TEXT
);
`;

// أعمدة أُضيفت بعد المرحلة 1 — تُضاف تلقائياً للبيانات القديمة
const MASTER_COLUMNS = {
  clients: [
    ['language', "TEXT DEFAULT 'fi'"],
    ['contact_name', "TEXT DEFAULT ''"],
    ['auto_chase', 'INTEGER DEFAULT 0'],
    ['address', "TEXT DEFAULT ''"],
    ['iban', "TEXT DEFAULT ''"],
    ['bic', "TEXT DEFAULT ''"],
    ['payment_days', 'INTEGER DEFAULT 14'],
    ['invoice_start', 'INTEGER DEFAULT 1000'],
  ],
};

// نسب ALV في فنلندا مع تواريخ السريان (قابلة للتعديل من الإعدادات)
const DEFAULT_VAT_RATES = [
  [25.5, 'النسبة العامة', '2024-09-01', null],
  [24, 'النسبة العامة (قديمة)', '2013-01-01', '2024-08-31'],
  [14, 'المخفّضة (قديمة)', '2013-01-01', '2025-12-31'],
  [13.5, 'المخفّضة: غذاء، مطاعم، نقل، إقامة', '2026-01-01', null],
  [10, 'المخفّضة الثانية', '2013-01-01', null],
  [0, 'معفاة / تصدير', '2000-01-01', null],
];

const CLIENT_SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  number TEXT PRIMARY KEY, name_fi TEXT, name_ar TEXT,
  type TEXT NOT NULL, vat_deductible INTEGER DEFAULT 1, active INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name TEXT, file_path TEXT, file_hash TEXT,
  source TEXT DEFAULT 'folder',
  received_at TEXT DEFAULT (datetime('now')),
  status TEXT DEFAULT 'review',
  doc_type TEXT,
  extracted_json TEXT, final_json TEXT,
  ai_error TEXT, reject_reason TEXT,
  voucher_id INTEGER,
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_docs_hash ON documents(file_hash);
CREATE INDEX IF NOT EXISTS idx_docs_status ON documents(status);
CREATE TABLE IF NOT EXISTS vouchers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number INTEGER NOT NULL UNIQUE,
  date TEXT NOT NULL,
  description TEXT,
  document_id INTEGER,
  reversal_of INTEGER,
  reversed_by INTEGER,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  voucher_id INTEGER NOT NULL,
  account TEXT NOT NULL,
  debit REAL DEFAULT 0, credit REAL DEFAULT 0,
  vat_rate REAL, vat_code TEXT,
  description TEXT
);
CREATE INDEX IF NOT EXISTS idx_lines_voucher ON lines(voucher_id);
CREATE TABLE IF NOT EXISTS vendor_rules (
  party_key TEXT PRIMARY KEY, party_name TEXT,
  account TEXT, doc_type TEXT, paid INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS locked_periods (
  period TEXT PRIMARY KEY, locked_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT DEFAULT (datetime('now')),
  action TEXT, entity TEXT, entity_id INTEGER,
  before_json TEXT, after_json TEXT
);
CREATE TABLE IF NOT EXISTS bank_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_key TEXT UNIQUE,
  date TEXT NOT NULL, amount REAL NOT NULL,
  counterparty TEXT, reference TEXT, message TEXT,
  batch TEXT, status TEXT DEFAULT 'open',
  document_id INTEGER, voucher_id INTEGER, note TEXT,
  imported_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bank_status ON bank_transactions(status);
CREATE TABLE IF NOT EXISTS chase_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT DEFAULT (datetime('now')),
  target_month TEXT, level INTEGER,
  to_addr TEXT, subject TEXT, body TEXT, items_json TEXT,
  auto INTEGER DEFAULT 0
);
`;

const CLIENT_COLUMNS = {
  documents: [['paid_voucher_id', 'INTEGER']],
};

function ensureColumns(db, spec) {
  for (const [table, cols] of Object.entries(spec)) {
    const have = new Set(db.exec(`PRAGMA table_info(${table})`)[0].values.map((r) => r[1]));
    for (const [name, def] of cols) if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
  }
}

function seedMaster(db) {
  ensureColumns(db, MASTER_COLUMNS);
  const count = db.exec('SELECT COUNT(*) FROM vat_rates')[0].values[0][0];
  if (count === 0) {
    const st = db.prepare('INSERT INTO vat_rates (rate,label,valid_from,valid_to) VALUES (?,?,?,?)');
    for (const r of DEFAULT_VAT_RATES) st.run(r);
    st.free();
  }
}

function seedClient(db) {
  ensureColumns(db, CLIENT_COLUMNS);
  // INSERT OR IGNORE: العملاء القدامى يحصلون على الحسابات الجديدة دون المساس بتعديلاتهم
  const st = db.prepare('INSERT OR IGNORE INTO accounts (number,name_fi,name_ar,type,vat_deductible) VALUES (?,?,?,?,?)');
  for (const a of DEFAULT_ACCOUNTS) st.run([a.number, a.fi, a.ar, a.type, a.vatDeductible === false ? 0 : 1]);
  st.free();
}

module.exports = { MASTER_SCHEMA, CLIENT_SCHEMA, seedMaster, seedClient, DEFAULT_VAT_RATES };
