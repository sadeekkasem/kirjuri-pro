// بداية فترة التجربة محفوظة في أكثر من مكان، فحذف مجلد بيانات التطبيق وحده لا يعيد التجربة.
// يؤخذ دائماً أقدم تاريخ صالح. القيم موقّعة (HMAC) فلا يكفي تعديلها يدوياً.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const SALT = 'kjr-trial-v1-7f3c9a';
const REG_KEY = 'HKCU\\Software\\KirjuriPro';
const sign = (d) => crypto.createHmac('sha256', SALT).update(d).digest('hex').slice(0, 16);
const pack = (d) => `${d}.${sign(d)}`;
const unpack = (v) => {
  const m = /^(\d{4}-\d{2}-\d{2})\.([0-9a-f]{16})$/.exec(String(v || '').trim());
  return m && sign(m[1]) === m[2] ? m[1] : null;
};

function regRead() {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync('reg', ['query', REG_KEY, '/v', 'Install'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = /Install\s+REG_SZ\s+(\S+)/.exec(out);
    return m ? unpack(m[1]) : null;
  } catch { return null; }
}
function regWrite(v) {
  if (process.platform !== 'win32') return;
  try { execFileSync('reg', ['add', REG_KEY, '/v', 'Install', '/t', 'REG_SZ', '/d', v, '/f'], { windowsHide: true, stdio: 'ignore' }); } catch (_) {}
}
function fileRead(f) { try { return unpack(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function fileWrite(f, v) { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, v); } catch (_) {} }

// files: مسارات إضافية خارج مجلد بيانات التطبيق
function anchorTrial(store, files = [], today = new Date().toISOString().slice(0, 10), { registry = true } = {}) {
  const cands = [store.getSetting('trial_start'), registry ? regRead() : null, ...files.map(fileRead)].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && d <= today);
  const start = cands.length ? cands.sort()[0] : today;
  const v = pack(start);
  if (store.getSetting('trial_start') !== start) store.setSetting('trial_start', start);
  if (registry) regWrite(v);
  for (const f of files) fileWrite(f, v);
  return start;
}

module.exports = { anchorTrial, pack, unpack };
