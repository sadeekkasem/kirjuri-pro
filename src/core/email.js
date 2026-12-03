// الإيميل: سحب مرفقات الفواتير (IMAP) وإرسال رسائل المطالبة (SMTP)
const fs = require('fs');
const path = require('path');
const { all, get, run } = require('./store');
const { NAMES, safeName } = require('./folders');

const ATTACH_EXT = ['.pdf', '.jpg', '.jpeg', '.jfif', '.png', '.webp', '.heic', '.heif', '.xml'];

// عنوان المرسل ← العميل (بريد كامل أو نطاق يبدأ بـ @)
function clientForSender(addr, clients) {
  const a = String(addr || '').toLowerCase().trim();
  if (!a) return null;
  const domain = a.split('@')[1];
  for (const c of clients) {
    const list = String(c.emails || '').split(/[,;\s]+/).filter(Boolean);
    if (list.includes(a)) return c;
  }
  for (const c of clients) {
    const list = String(c.emails || '').split(/[,;\s]+/).filter(Boolean);
    if (domain && list.includes('@' + domain)) return c;
  }
  return null;
}

// كلمة مرور عادية أو access token لحساب Microsoft
const imapAuth = (user, cred) => (cred && typeof cred === 'object' ? { user, accessToken: cred.accessToken } : { user, pass: cred });
const smtpAuth = (user, cred) => (cred && typeof cred === 'object' ? { type: 'OAuth2', user, accessToken: cred.accessToken } : { user, pass: cred });

class MailIntake {
  // clientFactory(cfg, password) يرجع كائناً بواجهة ImapFlow — قابل للاستبدال في الاختبار
  constructor({ store, folders, getConfig, getPassword, clientFactory, parse, onChange = () => {}, log = console, prepare = async () => {} }) {
    Object.assign(this, { store, folders, getConfig, getPassword, onChange, log, prepare });
    this.clientFactory = clientFactory || ((cfg, pass) => {
      const { ImapFlow } = require('imapflow');
      return new ImapFlow({ host: cfg.imap_host, port: Number(cfg.imap_port) || 993, secure: Number(cfg.imap_port || 993) === 993, auth: imapAuth(cfg.user, pass), logger: false });
    });
    this.parse = parse || ((src) => require('mailparser').simpleParser(src));
    this.busy = false;
    this.lastRun = null;
    this.lastError = null;
  }

  configured() {
    const c = this.getConfig();
    return !!(c && c.imap_host && c.user && this.getPassword());
  }

  async poll() {
    if (this.busy || !this.store.isUnlocked() || !this.configured()) return { skipped: true };
    try { await this.prepare(); } catch (e) { this.lastError = e.message; this.lastRun = new Date().toISOString(); throw e; }
    this.busy = true;
    const cfg = this.getConfig();
    const client = this.clientFactory(cfg, this.getPassword());
    const result = { messages: 0, files: 0, unknown: 0, skipped: 0 };
    const clients = this.store.listClients();
    try {
      await client.connect();
      const lock = await client.getMailboxLock(cfg.mailbox || 'INBOX');
      try {
        const uids = (await client.search({ seen: false }, { uid: true })) || [];
        for (const uid of uids.slice(-100)) {
          // رسائل المرسلين غير المعروفين تبقى كما هي (غير مقروءة) إلا إذا كان الصندوق مخصصاً للفواتير
          const env = await client.fetchOne(uid, { envelope: true }, { uid: true });
          const from = env?.envelope?.from?.[0]?.address || '';
          if (!cfg.accept_unknown && !clientForSender(from, clients)) { result.skipped++; continue; }
          const msg = await client.fetchOne(uid, { source: true }, { uid: true });
          if (!msg || !msg.source) continue;
          const saved = await this.handleMessage(msg.source);
          if (saved) { result.messages++; result.files += saved.files; if (!saved.client) result.unknown++; }
          await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
        }
      } finally {
        lock.release();
      }
      await client.logout();
      this.lastError = null;
    } catch (e) {
      this.lastError = friendlyError(e, 'imap');
      try { await client.logout(); } catch {}
      throw e;
    } finally {
      this.busy = false;
      this.lastRun = new Date().toISOString();
    }
    return result;
  }

  // يحفظ المرفقات في مجلد وارد العميل؛ مراقب المجلد يكمل الباقي
  async handleMessage(source) {
    const mail = await this.parse(source);
    const messageId = mail.messageId || `${mail.date?.toISOString?.() || ''}|${mail.subject || ''}`;
    if (get(this.store.master, 'SELECT id FROM email_log WHERE message_id=?', [messageId])) return null;
    const from = mail.from?.value?.[0]?.address || '';
    const clients = this.store.listClients();
    const client = clientForSender(from, clients);
    const dir = path.join(this.folders.inbox, client ? client.folder : NAMES.general);
    fs.mkdirSync(dir, { recursive: true });
    const day = (mail.date ? new Date(mail.date) : new Date()).toISOString().slice(0, 10);
    const files = [];
    for (const att of mail.attachments || []) {
      const ext = path.extname(att.filename || '').toLowerCase() || (att.contentType === 'application/pdf' ? '.pdf' : '');
      if (!ATTACH_EXT.includes(ext)) continue;
      if (att.contentDisposition === 'inline' && /^image\//.test(att.contentType) && att.size < 20000) continue; // شعارات التوقيع
      const base = safeName(`${day}_${path.basename(att.filename || 'liite', ext)}`, 100);
      let dest = path.join(dir, base + ext);
      let i = 2;
      while (fs.existsSync(dest)) dest = path.join(dir, `${base}(${i++})${ext}`);
      fs.writeFileSync(dest, att.content);
      files.push(path.basename(dest));
    }
    this.store.withMaster((db) => run(db, 'INSERT INTO email_log(message_id,from_addr,subject,client_id,files,note) VALUES(?,?,?,?,?,?)',
      [messageId, from, mail.subject || '', client?.id || null, JSON.stringify(files), files.length ? null : 'بلا مرفقات فواتير']));
    if (files.length) this.store.masterAudit(client?.id || null, 'email_received', `${from}: ${files.join(', ')}`);
    this.onChange(client?.id || null);
    return { client, files: files.length };
  }

  recent(limit = 50) {
    return all(this.store.master, 'SELECT * FROM email_log ORDER BY id DESC LIMIT ?', [limit]);
  }
}

class Mailer {
  constructor({ getConfig, getPassword, transportFactory, prepare = async () => {} }) {
    Object.assign(this, { getConfig, getPassword, prepare });
    this.transportFactory = transportFactory || ((cfg, pass) => require('nodemailer').createTransport({
      host: cfg.smtp_host, port: Number(cfg.smtp_port) || 465, secure: Number(cfg.smtp_port || 465) === 465, auth: smtpAuth(cfg.user, pass),
    }));
  }
  configured() {
    const c = this.getConfig();
    return !!(c && c.smtp_host && c.user && this.getPassword());
  }
  async send({ to, subject, text, attachments }) {
    if (!this.configured()) throw new Error('إعدادات إرسال الإيميل (SMTP) غير مكتملة');
    await this.prepare();
    const cfg = this.getConfig();
    const t = this.transportFactory(cfg, this.getPassword());
    const from = cfg.from_name ? `"${cfg.from_name.replace(/"/g, '')}" <${cfg.user}>` : cfg.user;
    return t.sendMail({ from, to, subject, text, attachments });
  }
  async verify() {
    await this.prepare();
    const cfg = this.getConfig();
    return this.transportFactory(cfg, this.getPassword()).verify();
  }
}

// رسائل خطأ مفهومة بدل الرسائل التقنية
function friendlyError(e, kind) {
  const inner = e && e.errors && e.errors.length ? e.errors : [e];
  const codes = inner.map((x) => x && x.code).filter(Boolean);
  const raw = [e && e.message, e && e.responseText, e && e.response].filter(Boolean).join(' ').trim();
  if (codes.includes('ENOTFOUND') || codes.includes('EAI_AGAIN')) return 'اسم الخادم غير صحيح أو لا يوجد اتصال بالإنترنت';
  if (codes.some((c) => ['ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH'].includes(c))) return 'تعذّر الوصول للخادم: تحقق من اسم الخادم والمنفذ، أو أن مضاد الفيروسات/الشبكة لا يحجب الاتصال';
  if ((e && e.authenticationFailed) || /AUTHENTICATIONFAILED|Invalid credentials|535|Username and Password not accepted/i.test(raw)) {
    return 'الخادم رفض اسم المستخدم أو كلمة المرور. مع Gmail: استخدم «App password» من نفس الحساب المكتوب، وتأكد أن التحقق بخطوتين مفعّل';
  }
  if (/Command failed/i.test(raw)) return 'رفض الخادم الطلب (غالباً اسم المستخدم أو كلمة المرور خطأ)' + (e.responseText ? ': ' + e.responseText : '');
  return raw || (codes.length ? codes.join(', ') : 'خطأ غير معروف في ' + (kind === 'smtp' ? 'الإرسال' : 'الاستلام'));
}

// تنظيف كلمة مرور التطبيق: حذف المسافات والرموز المخفية، ورفض الحروف غير الإنجليزية
function cleanSecret(s) {
  const t = String(s || '').replace(/[\s\u00a0\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
  if (/[^\x21-\x7e]/.test(t)) throw new Error('كلمة المرور فيها حروف غير إنجليزية — غالباً كانت لغة لوحة المفاتيح عربية. بدّلها إلى ENG واكتبها من جديد');
  return t;
}

module.exports = { MailIntake, Mailer, clientForSender, friendlyError, cleanSecret };
