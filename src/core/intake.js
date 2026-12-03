// استقبال الملفات: من الوارد ← فحص ← قراءة بالذكاء الاصطناعي ← بانتظار المراجعة
const fs = require('fs');
const path = require('path');
const { sha256 } = require('./crypto');
const { all, get, run } = require('./store');
const { matchClient, normalize } = require('./ai');
const { isFinvoice, parseFinvoice } = require('./finvoice');

function partyKey(p) {
  if (!p) return null;
  if (p.y_tunnus) return 'Y:' + String(p.y_tunnus).replace(/\s/g, '').toUpperCase();
  if (p.name) return 'N:' + String(p.name).trim().toLowerCase();
  return null;
}

class Intake {
  constructor({ store, folders, extract, getAi, onChange = () => {}, onUsage = () => {}, aiBlocked = () => null, log = console }) {
    this.onUsage = onUsage; // تسجيل الاستهلاك بعد كل طلب
    this.aiBlocked = aiBlocked; // () => سبب المنع (الميزانية) أو null
    this.store = store;
    this.folders = folders;
    this.extract = extract; // async ({apiKey, model, filePath, clients, accounts}) => {raw}
    this.getAi = getAi; // () => {apiKey, model}
    this.onChange = onChange;
    this.log = log;
    this.queue = Promise.resolve();
    this.waiting = [];
  }

  enqueue(file) {
    if (!this.store.isUnlocked()) { this.waiting.push(file); return this.queue; }
    this.queue = this.queue.then(() => this.process(file)).catch((e) => this.log.error('intake', file, e));
    return this.queue;
  }

  flushWaiting() {
    const w = this.waiting.splice(0);
    w.forEach((f) => this.enqueue(f));
    return this.queue;
  }

  // يعيد مسح الوارد عند الفتح (لملفات وصلت والتطبيق مغلق)
  scanInbox() {
    const walk = (dir, depth) => {
      if (!fs.existsSync(dir)) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name);
        if (e.isDirectory() && depth < 1) walk(f, depth + 1);
        else if (e.isFile()) this.enqueue(f);
      }
    };
    walk(this.folders.inbox, 0);
    return this.queue;
  }

  async process(file) {
    if (!fs.existsSync(file) || this.folders.isIgnorable(file)) return null;
    const store = this.store;
    const clients = store.listClients();
    const folderName = this.folders.inboxFolderOf(file);
    let client = folderName ? clients.find((c) => c.folder === folderName) || null : null;

    const isXml = path.extname(file).toLowerCase() === '.xml';
    if (!this.folders.isSupported(file) || (isXml && !isFinvoice(fs.readFileSync(file, 'utf8')))) {
      const dest = this.folders.move(file, this.folders.rejectedDir(client?.folder));
      fs.writeFileSync(dest + '.سبب_الرفض.txt', 'نوع ملف غير مدعوم. المدعوم: PDF, JPG, PNG, WEBP, Finvoice XML');
      store.masterAudit(client?.id || null, 'reject_unsupported', path.basename(file));
      this.onChange(client?.id || null);
      return { status: 'unsupported' };
    }

    const buf = fs.readFileSync(file);
    const hash = sha256(buf);

    // تكرار نفس الملف تماماً لعميل معروف ← رفض تلقائي
    if (client && this._hashExists(client.id, hash)) return this._rejectDuplicate(client, file, hash);

    // القراءة بالذكاء الاصطناعي (إن وُجد مفتاح)
    let raw = null;
    let aiError = null;
    if (isXml) {
      try { raw = parseFinvoice(buf.toString('utf8')); } catch (e) { aiError = 'تعذّرت قراءة Finvoice: ' + e.message; }
    } else {
      const r = await this._readAi(file, client, clients);
      raw = r.raw; aiError = r.error;
    }

    // تحديد العميل والدور (بائع/مشتري)
    let role = 'buyer';
    if (raw) {
      const m = matchClient(raw, client ? [client] : clients);
      if (m) { client = client || m.client; role = m.role; }
      else if (!client) client = null;
    }

    if (!client) {
      const dest = this.folders.move(file, this.folders.pendingDir(null));
      store.withMaster((db) => run(db, 'INSERT INTO unassigned(file_name,file_path,file_hash,extracted_json,error) VALUES(?,?,?,?,?)', [path.basename(dest), dest, hash, raw ? JSON.stringify(raw) : null, aiError]));
      store.masterAudit(null, 'unassigned', path.basename(dest));
      this.onChange(null);
      return { status: 'unassigned', path: dest };
    }

    if (this._hashExists(client.id, hash)) return this._rejectDuplicate(client, file, hash);
    return this._createDoc(client, file, hash, raw, role, aiError, 'folder');
  }

  // القراءة بالذكاء الاصطناعي مع تسجيل الاستهلاك واحترام الميزانية
  async _readAi(file, client, clients) {
    const { provider = 'claude', apiKey, model } = this.getAi();
    if (!apiKey) return { raw: null, error: 'لم يُضبط مفتاح الذكاء الاصطناعي — أدخل البيانات يدوياً أو أضف المفتاح من صفحة «الذكاء الاصطناعي»' };
    const blocked = this.aiBlocked();
    if (blocked) return { raw: null, error: blocked };
    const accounts = client ? all(this.store.client(client.id), 'SELECT number,name_fi,type FROM accounts WHERE active=1') : require('./accounts').DEFAULT_ACCOUNTS.map((a) => ({ number: a.number, name_fi: a.fi, type: a.type }));
    try {
      const r = await this.extract({ provider, apiKey, model, filePath: file, clients, accounts });
      this.onUsage({ provider, model: r.model || model, clientId: client?.id, file: path.basename(file), usage: r.usage, ok: true });
      if (r.fallback && r.raw) r.raw.notes = [r.raw.notes, `قُرئت بالنموذج الاحتياطي ${r.fallback} لأن ${model} كان مزدحماً — راجعها بعناية.`].filter(Boolean).join(' ');
      return { raw: r.raw, error: null };
    } catch (e) {
      this.onUsage({ provider, model, clientId: client?.id, file: path.basename(file), usage: e.usage, ok: false, error: e.message });
      return { raw: null, error: e.message };
    }
  }

  // إعادة قراءة مستند بانتظار المراجعة (بعد إضافة المفتاح أو تغيير المزوّد)
  async reread(clientId, docId) {
    const db = this.store.client(clientId);
    const d = get(db, "SELECT * FROM documents WHERE id=? AND status='review'", [docId]);
    if (!d) throw new Error('المستند ليس بانتظار المراجعة');
    if (!d.file_path || !fs.existsSync(d.file_path)) throw new Error('ملف المستند غير موجود');
    const client = this.store.getClient(clientId);
    let raw = null, error = null;
    if (path.extname(d.file_path).toLowerCase() === '.xml') {
      try { raw = parseFinvoice(fs.readFileSync(d.file_path, 'utf8')); } catch (e) { error = e.message; }
    } else ({ raw, error } = await this._readAi(d.file_path, client, [client]));
    if (!raw) throw new Error(error || 'تعذّرت القراءة');
    const m = matchClient(raw, [client]);
    const pre = normalize(raw, m?.role || 'buyer', null);
    const rule = get(db, 'SELECT * FROM vendor_rules WHERE party_key=?', [partyKey(pre.party)]);
    const doc = normalize(raw, m?.role || 'buyer', rule);
    this.store.withClient(clientId, (cdb) => {
      run(cdb, "UPDATE documents SET extracted_json=?, final_json=NULL, doc_type=?, ai_error=NULL, updated_at=datetime('now') WHERE id=?", [JSON.stringify(doc), doc.doc_type, docId]);
      run(cdb, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('ai_reread','document',?,?)", [docId, JSON.stringify({ provider: this.getAi().provider })]);
    });
    this.onChange(clientId);
    return doc;
  }

  _hashExists(clientId, hash) {
    return !!get(this.store.client(clientId), "SELECT id FROM documents WHERE file_hash=? AND status!='rejected'", [hash]);
  }

  _rejectDuplicate(client, file, hash) {
    const dest = this.folders.move(file, this.folders.rejectedDir(client.folder));
    fs.writeFileSync(dest + '.سبب_الرفض.txt', 'ملف مكرر: نفس الملف موجود مسبقاً لدى هذا العميل.');
    this.store.withClient(client.id, (db) => {
      const id = run(db, "INSERT INTO documents(file_name,file_path,file_hash,status,reject_reason) VALUES(?,?,?,'rejected','ملف مكرر')", [path.basename(dest), dest, 'dup:' + hash]);
      run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('auto_reject_duplicate','document',?,?)", [id, JSON.stringify({ file: path.basename(dest) })]);
    });
    this.onChange(client.id);
    return { status: 'duplicate', path: dest };
  }

  // إنشاء مستند بانتظار المراجعة لعميل محدد (يُستخدم أيضاً عند إسناد ملف غير محدد يدوياً)
  _createDoc(client, file, hash, raw, role, aiError, source) {
    const store = this.store;
    const db = store.client(client.id);
    let doc = null;
    if (raw) {
      const pre = normalize(raw, role, null);
      const rule = get(db, 'SELECT * FROM vendor_rules WHERE party_key=?', [partyKey(pre.party)]);
      doc = normalize(raw, role, rule);
      // تحذير تكرار برقم الفاتورة + الطرف
      if (doc.invoice_number) {
        const others = all(db, "SELECT final_json, extracted_json FROM documents WHERE status IN ('review','approved')");
        const key = partyKey(doc.party);
        const dup = others.some((o) => {
          const d = JSON.parse(o.final_json || o.extracted_json || 'null');
          return d && d.invoice_number === doc.invoice_number && partyKey(d.party) === key;
        });
        if (dup) doc.notes = ((doc.notes || '') + ' تنبيه: يوجد مستند بنفس الرقم ونفس الطرف.').trim();
      }
    }
    const dest = this.folders.move(file, this.folders.pendingDir(client.folder));
    const id = store.withClient(client.id, (cdb) => {
      const id = run(cdb, "INSERT INTO documents(file_name,file_path,file_hash,source,status,doc_type,extracted_json,ai_error) VALUES(?,?,?,?,'review',?,?,?)",
        [path.basename(dest), dest, hash, source, doc?.doc_type || null, doc ? JSON.stringify(doc) : null, aiError]);
      run(cdb, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('received','document',?,?)", [id, JSON.stringify({ file: path.basename(dest), source, ai: !!doc })]);
      return id;
    });
    this.onChange(client.id);
    return { status: 'review', id, path: dest };
  }

  // إسناد ملف من "غير محدد" إلى عميل
  assign(unassignedId, clientId, role = 'buyer') {
    const u = get(this.store.master, "SELECT * FROM unassigned WHERE id=? AND status='open'", [unassignedId]);
    if (!u) throw new Error('الملف غير موجود');
    const client = this.store.getClient(clientId);
    if (!fs.existsSync(u.file_path)) throw new Error('الملف لم يعد موجوداً في مجلد بانتظار المراجعة');
    if (this._hashExists(client.id, u.file_hash)) {
      this.store.withMaster((db) => run(db, "UPDATE unassigned SET status='done' WHERE id=?", [u.id]));
      return this._rejectDuplicate(client, u.file_path, u.file_hash);
    }
    const raw = u.extracted_json ? JSON.parse(u.extracted_json) : null;
    const res = this._createDoc(client, u.file_path, u.file_hash, raw, role, u.error, 'folder');
    this.store.withMaster((db) => run(db, "UPDATE unassigned SET status='done' WHERE id=?", [u.id]));
    this.store.masterAudit(client.id, 'assigned', u.file_name);
    return res;
  }
}

module.exports = { Intake, partyKey };
