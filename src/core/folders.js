// مجلد Kirjuri على سطح المكتب وقواعد نقل الملفات وتسميتها
const fs = require('fs');
const path = require('path');

const NAMES = {
  root: 'Kirjuri',
  inbox: '01_الوارد',
  general: '_عام',
  pending: '02_بانتظار_المراجعة',
  unassigned: '_غير_محدد',
  done: '03_تمت_المراجعة',
  rejected: '04_المرفوض',
  reports: '05_التقارير',
  backup: '06_النسخ_الاحتياطي',
};

const TYPE_FOLDERS = { sales: 'المبيعات', purchase: 'المشتريات', expense: 'المصروفات' };
const SUPPORTED = ['.pdf', '.jpg', '.jpeg', '.jfif', '.png', '.webp', '.heic', '.heif', '.xml'];

function safeName(s, max = 60) {
  return String(s || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, max) || 'بدون_اسم';
}

class Folders {
  constructor(desktopDir) {
    this.root = path.join(desktopDir, NAMES.root);
  }
  p(...parts) { return path.join(this.root, ...parts); }
  get inbox() { return this.p(NAMES.inbox); }

  ensure(clients = []) {
    for (const k of ['inbox', 'pending', 'done', 'rejected', 'reports', 'backup']) fs.mkdirSync(this.p(NAMES[k]), { recursive: true });
    fs.mkdirSync(this.p(NAMES.inbox, NAMES.general), { recursive: true });
    fs.mkdirSync(this.p(NAMES.pending, NAMES.unassigned), { recursive: true });
    for (const c of clients) this.ensureClient(c.folder);
  }

  ensureClient(folder) {
    fs.mkdirSync(this.p(NAMES.inbox, folder), { recursive: true });
  }

  isSupported(file) { return SUPPORTED.includes(path.extname(file).toLowerCase()); }

  isIgnorable(file) {
    const b = path.basename(file);
    return b.startsWith('~$') || b.startsWith('.') || /\.(tmp|crdownload|part)$/i.test(b) || b.toLowerCase() === 'desktop.ini' || b.toLowerCase() === 'thumbs.db';
  }

  // اسم مجلد العميل من مسار الملف داخل الوارد (أو null إن كان في الجذر أو _عام)
  inboxFolderOf(file) {
    const rel = path.relative(this.inbox, file);
    const parts = rel.split(path.sep);
    if (parts.length < 2 || parts[0] === NAMES.general) return null;
    return parts[0];
  }

  pendingDir(folder) { return this.p(NAMES.pending, folder || NAMES.unassigned); }
  rejectedDir(folder) { return this.p(NAMES.rejected, folder || NAMES.general); }
  reportsDir(folder, year) { return this.p(NAMES.reports, folder, String(year)); }
  doneDir(folder, date, docType) {
    const [y, m] = String(date || new Date().toISOString()).slice(0, 7).split('-');
    return this.p(NAMES.done, folder, y, m, TYPE_FOLDERS[docType] || TYPE_FOLDERS.expense);
  }

  // نقل آمن: لا يُحذف أي ملف، وعند تطابق الاسم يضاف رقم
  move(src, destDir, newBase) {
    fs.mkdirSync(destDir, { recursive: true });
    const ext = path.extname(src);
    const base = newBase ? safeName(newBase, 120) : path.basename(src, ext);
    let dest = path.join(destDir, base + ext);
    let i = 2;
    while (fs.existsSync(dest) && path.resolve(dest) !== path.resolve(src)) dest = path.join(destDir, `${base}(${i++})${ext}`);
    if (path.resolve(dest) === path.resolve(src)) return src;
    try {
      fs.renameSync(src, dest);
    } catch (e) {
      if (e.code !== 'EXDEV') throw e;
      fs.copyFileSync(src, dest);
      fs.unlinkSync(src);
    }
    return dest;
  }

  approvedName(doc) {
    const gross = Number(doc.totals?.gross || 0).toFixed(2);
    return [doc.invoice_date || 'بدون_تاريخ', safeName(doc.party?.name, 40), safeName(doc.invoice_number || 'بدون_رقم', 30), gross].join('_');
  }
}

module.exports = { Folders, NAMES, TYPE_FOLDERS, SUPPORTED, safeName };
