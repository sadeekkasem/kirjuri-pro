// مخزن البيانات: قاعدة رئيسية + ملف مشفّر منفصل لكل عميل
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');
const { deriveKey, encrypt, decrypt } = require('./crypto');
const { MASTER_SCHEMA, CLIENT_SCHEMA, seedMaster, seedClient } = require('./schema');

function wasmDir() {
  return path.dirname(require.resolve('sql.js')).replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}

// أدوات استعلام بسيطة فوق sql.js
function all(db, sql, params = []) {
  const st = db.prepare(sql);
  st.bind(params);
  const rows = [];
  while (st.step()) rows.push(st.getAsObject());
  st.free();
  return rows;
}
function get(db, sql, params = []) {
  return all(db, sql, params)[0] || null;
}
function run(db, sql, params = []) {
  const st = db.prepare(sql);
  st.run(params);
  st.free();
  return db.exec('SELECT last_insert_rowid()')[0].values[0][0];
}

const ROLES = ['admin', 'accountant', 'viewer'];

class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.SQL = null;
    this.key = null;
    this.master = null;
    this.clients = new Map();
    this.user = null;
  }

  async init() {
    fs.mkdirSync(path.join(this.dataDir, 'clients'), { recursive: true });
    this.SQL = await initSqlJs({ locateFile: (f) => path.join(wasmDir(), f) });
  }

  get configPath() { return path.join(this.dataDir, 'vault.json'); }
  get masterPath() { return path.join(this.dataDir, 'master.db.enc'); }
  clientPath(id) { return path.join(this.dataDir, 'clients', `client_${id}.db.enc`); }

  isSetup() { return fs.existsSync(this.configPath); }
  isUnlocked() { return !!this.key; }

  // ===== المستخدمون =====
  // مفتاح بيانات واحد (DK) يشفّر كل الملفات، ويُحفظ ملفوفاً بكلمة مرور كل مستخدم.
  // الإصدارات القديمة (v1): المفتاح المشتق من كلمة المرور هو نفسه DK، فتُرحَّل دون إعادة تشفير.
  _vault() { return JSON.parse(fs.readFileSync(this.configPath, 'utf8')); }
  _saveVault(v) {
    const tmp = this.configPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
    fs.renameSync(tmp, this.configPath);
  }
  _wrap(user, password, role, display) {
    if (!password || String(password).length < 8) throw new Error('كلمة المرور يجب أن تكون 8 أحرف على الأقل');
    const salt = crypto.randomBytes(16);
    return { username: user, display: display || user, role, salt: salt.toString('base64'),
      wrapped: encrypt(this.key, deriveKey(password, salt)).toString('base64'), disabled: false, created: new Date().toISOString() };
  }
  static cleanUser(u) {
    const v = String(u || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{2,32}$/.test(v)) throw new Error('اسم المستخدم: حروف إنجليزية وأرقام فقط (2–32)');
    return v;
  }
  hasUsers() { return this.isSetup() && (this._vault().users || []).length > 0; }
  listUsers() {
    if (!this.isSetup()) return [];
    return (this._vault().users || []).map(({ username, display, role, disabled, created }) => ({ username, display, role, disabled: !!disabled, created }));
  }
  _admin() { this._need(); if (!this.user || this.user.role !== 'admin') throw new Error('هذا الإجراء للمدير فقط'); }

  setup(password, username = 'admin', display = '') {
    if (this.isSetup()) throw new Error('التطبيق مُعدّ مسبقاً');
    const user = Store.cleanUser(username);
    this.key = crypto.randomBytes(32);
    const verifier = encrypt(Buffer.from('kirjuri-ok'), this.key).toString('base64');
    let u;
    try { u = this._wrap(user, password, 'admin', display); } catch (e) { this.key = null; throw e; }
    this._saveVault({ version: 2, verifier, users: [u] });
    this.user = { username: u.username, display: u.display, role: 'admin' };
    this._openMaster();
  }

  _verify(key, v) {
    try { return decrypt(Buffer.from(v.verifier, 'base64'), key).toString() === 'kirjuri-ok'; } catch { return false; }
  }

  unlock(password, username) {
    const v = this._vault();
    const users = v.users || [];
    if (!users.length) {
      // v1: كلمة مرور واحدة → تُرحَّل إلى مستخدم «admin»
      const key = deriveKey(password, Buffer.from(v.salt, 'base64'));
      if (!this._verify(key, v)) return false;
      this.key = key;
      const u = this._wrap('admin', password, 'admin', 'admin');
      this._saveVault({ version: 2, verifier: v.verifier, users: [u] });
      this.user = { username: 'admin', display: 'admin', role: 'admin' };
      this._openMaster();
      return true;
    }
    let name = String(username || '').trim().toLowerCase();
    if (!name) name = users.length === 1 ? users[0].username : 'admin';
    const u = users.find((x) => x.username === name);
    if (!u) return false;
    let key;
    try { key = decrypt(Buffer.from(u.wrapped, 'base64'), deriveKey(password, Buffer.from(u.salt, 'base64'))); } catch { return false; }
    if (!this._verify(key, v)) return false;
    if (u.disabled) throw new Error('هذا الحساب موقوف. راجع المدير');
    this.key = key;
    this.user = { username: u.username, display: u.display, role: u.role };
    this._openMaster();
    return true;
  }

  addUser({ username, display, role, password }) {
    this._admin();
    const user = Store.cleanUser(username);
    if (!ROLES.includes(role)) throw new Error('صلاحية غير معروفة');
    const v = this._vault();
    if ((v.users || []).some((x) => x.username === user)) throw new Error('اسم المستخدم موجود مسبقاً');
    v.users.push(this._wrap(user, password, role, String(display || '').trim()));
    this._saveVault(v);
    this.masterAudit(null, 'user_add', `${user} (${role})`);
  }

  updateUser(username, { display, role, disabled }) {
    this._admin();
    const v = this._vault();
    const u = v.users.find((x) => x.username === username);
    if (!u) throw new Error('المستخدم غير موجود');
    if (role !== undefined && !ROLES.includes(role)) throw new Error('صلاحية غير معروفة');
    const next = { ...u, ...(display !== undefined ? { display: String(display).trim() || u.username } : {}), ...(role !== undefined ? { role } : {}), ...(disabled !== undefined ? { disabled: !!disabled } : {}) };
    const admins = v.users.filter((x) => (x.username === username ? next : x)).filter((x) => x.role === 'admin' && !x.disabled);
    if (!admins.length) throw new Error('يجب أن يبقى مدير واحد نشط على الأقل');
    if (username === this.user.username && (next.disabled || next.role !== 'admin')) throw new Error('لا يمكنك إيقاف حسابك أو إزالة صلاحية المدير عن نفسك');
    Object.assign(u, next);
    this._saveVault(v);
    this.masterAudit(null, 'user_update', `${username}: ${JSON.stringify({ display, role, disabled })}`);
  }

  // المستخدم يغيّر كلمة مروره بإدخال القديمة؛ المدير يعيد تعيين كلمة مرور غيره
  setPassword(username, newPassword, oldPassword) {
    this._need();
    const v = this._vault();
    const u = v.users.find((x) => x.username === username);
    if (!u) throw new Error('المستخدم غير موجود');
    if (username === this.user.username) {
      try { decrypt(Buffer.from(u.wrapped, 'base64'), deriveKey(oldPassword || '', Buffer.from(u.salt, 'base64'))); } catch { throw new Error('كلمة المرور الحالية غير صحيحة'); }
    } else this._admin();
    const w = this._wrap(u.username, newPassword, u.role, u.display);
    Object.assign(u, { salt: w.salt, wrapped: w.wrapped });
    this._saveVault(v);
    this.masterAudit(null, 'user_password', username);
  }

  lock() {
    if (!this.key) return;
    this.saveAll();
    for (const db of this.clients.values()) db.close();
    this.clients.clear();
    if (this.master) this.master.close();
    this.master = null;
    this.key = null;
    this.user = null;
  }

  _load(file, schema, seed) {
    let db;
    if (fs.existsSync(file)) db = new this.SQL.Database(decrypt(fs.readFileSync(file), this.key));
    else db = new this.SQL.Database();
    db.create_function('kj_user', () => (this.user ? this.user.username : 'system'));
    db.exec(schema);
    seed(db);
    // كل سطر في السجل يحمل اسم المستخدم الحالي
    if (!db.exec('PRAGMA table_info(audit)')[0].values.some((r) => r[1] === 'user')) db.exec('ALTER TABLE audit ADD COLUMN user TEXT');
    db.exec("CREATE TRIGGER IF NOT EXISTS audit_user AFTER INSERT ON audit WHEN NEW.user IS NULL BEGIN UPDATE audit SET user=kj_user() WHERE id=NEW.id; END;");
    return db;
  }

  _write(db, file) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, encrypt(Buffer.from(db.export()), this.key));
    fs.renameSync(tmp, file);
  }

  _openMaster() {
    this.master = this._load(this.masterPath, MASTER_SCHEMA, seedMaster);
    this._write(this.master, this.masterPath);
  }

  _need() { if (!this.key) throw new Error('التطبيق مقفل'); }

  client(id) {
    this._need();
    id = Number(id);
    if (!this.clients.has(id)) {
      if (!get(this.master, 'SELECT id FROM clients WHERE id=?', [id])) throw new Error('العميل غير موجود');
      const db = this._load(this.clientPath(id), CLIENT_SCHEMA, seedClient);
      this.clients.set(id, db);
      this._write(db, this.clientPath(id));
    }
    return this.clients.get(id);
  }

  // تنفيذ تعديلات داخل معاملة ثم حفظ الملف المشفّر فوراً
  withMaster(fn) {
    this._need();
    return this._tx(this.master, fn, () => this._write(this.master, this.masterPath));
  }
  withClient(id, fn) {
    const db = this.client(id);
    return this._tx(db, fn, () => this._write(db, this.clientPath(id)));
  }
  _tx(db, fn, save) {
    db.exec('BEGIN');
    let result;
    try {
      result = fn(db);
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      throw e;
    }
    save();
    return result;
  }

  saveAll() {
    if (!this.key) return;
    if (this.master) this._write(this.master, this.masterPath);
    for (const [id, db] of this.clients) this._write(db, this.clientPath(id));
  }

  // نسخة احتياطية يومية (ملفات مشفّرة كما هي)
  backupTo(dir) {
    const day = new Date().toISOString().slice(0, 10);
    const target = path.join(dir, day);
    if (fs.existsSync(target)) return null;
    this.saveAll();
    fs.mkdirSync(path.join(target, 'clients'), { recursive: true });
    fs.copyFileSync(this.configPath, path.join(target, 'vault.json'));
    if (fs.existsSync(this.masterPath)) fs.copyFileSync(this.masterPath, path.join(target, 'master.db.enc'));
    for (const f of fs.readdirSync(path.join(this.dataDir, 'clients'))) {
      if (f.endsWith('.enc')) fs.copyFileSync(path.join(this.dataDir, 'clients', f), path.join(target, 'clients', f));
    }
    return target;
  }

  // الإعدادات
  getSetting(key, def = null) {
    const r = get(this.master, 'SELECT value FROM settings WHERE key=?', [key]);
    return r ? r.value : def;
  }
  setSetting(key, value) {
    this.withMaster((db) => run(db, 'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, value]));
  }

  listClients() {
    this._need();
    return all(this.master, 'SELECT * FROM clients WHERE active=1 ORDER BY name');
  }
  getClient(id) { return get(this.master, 'SELECT * FROM clients WHERE id=?', [id]); }
  findClientByFolder(folder) { return get(this.master, 'SELECT * FROM clients WHERE folder=? AND active=1', [folder]); }

  vatRatesFor(date) {
    const d = date || new Date().toISOString().slice(0, 10);
    return all(this.master, 'SELECT rate,label FROM vat_rates WHERE valid_from<=? AND (valid_to IS NULL OR valid_to>=?) ORDER BY rate DESC', [d, d]);
  }

  masterAudit(clientId, action, detail) {
    this.withMaster((db) => run(db, 'INSERT INTO audit(client_id,action,detail) VALUES(?,?,?)', [clientId, action, detail]));
  }
}

module.exports = { Store, ROLES, all, get, run };
