// الترخيص: مفاتيح موقّعة (Ed25519) يتحقق منها التطبيق دون إنترنت + فترة تجربة 30 يوماً
// المفتاح الخاص للتوقيع يبقى عند صاحب التطبيق فقط (أداة tools/license-tool.js)
const crypto = require('crypto');

const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAwsGXDpiIiJc+IFCkDA/pOSofIPhb9LCCCTVStuhrfOw=
-----END PUBLIC KEY-----`;

const TRIAL_DAYS = 30;
const PLANS = {
  starter: { ar: 'Starter', maxClients: 5 },
  pro: { ar: 'Pro', maxClients: 25 },
  office: { ar: 'Office', maxClients: null },
};

const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

// يُستخدم في أداة الإصدار فقط
function signLicense(payload, privateKeyPem) {
  const data = Buffer.from(JSON.stringify(payload));
  const sig = crypto.sign(null, data, crypto.createPrivateKey(privateKeyPem));
  return `KJR1-${b64u(data)}.${b64u(sig)}`;
}

function parseLicense(key, publicKeyPem = PUBLIC_KEY) {
  const k = String(key || '').replace(/\s/g, '');
  const m = k.match(/^KJR1-([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/);
  if (!m) throw new Error('صيغة مفتاح الترخيص غير صحيحة');
  const data = unb64u(m[1]);
  let ok = false;
  try { ok = crypto.verify(null, data, crypto.createPublicKey(publicKeyPem), unb64u(m[2])); } catch { ok = false; }
  if (!ok) throw new Error('مفتاح الترخيص غير صالح (التوقيع لا يطابق)');
  const p = JSON.parse(data.toString('utf8'));
  if (!PLANS[p.plan]) throw new Error('خطة غير معروفة في المفتاح');
  return p;
}

// حالة الترخيص الحالية
function status(store, today = new Date(), publicKeyPem = PUBLIC_KEY) {
  let trialStart = store.getSetting('trial_start');
  if (!trialStart) { trialStart = today.toISOString().slice(0, 10); store.setSetting('trial_start', trialStart); }
  const t = today.toISOString().slice(0, 10);
  const key = store.getSetting('license_key');
  if (key) {
    try {
      const lic = parseLicense(key, publicKeyPem);
      const expired = lic.expires && lic.expires < t;
      const days = lic.expires ? Math.ceil((Date.parse(lic.expires) - Date.parse(t)) / 864e5) : null;
      return { mode: expired ? 'expired' : 'licensed', license: lic, plan: lic.plan, maxClients: PLANS[lic.plan].maxClients, daysLeft: days, active: !expired };
    } catch (e) {
      return { mode: 'invalid', error: e.message, active: false, maxClients: 0 };
    }
  }
  const used = Math.floor((Date.parse(t) - Date.parse(trialStart)) / 864e5);
  const left = TRIAL_DAYS - used;
  return { mode: left > 0 ? 'trial' : 'expired', trialStart, daysLeft: Math.max(0, left), maxClients: left > 0 ? null : 0, active: left > 0 };
}

function activate(store, key, publicKeyPem = PUBLIC_KEY) {
  const lic = parseLicense(key, publicKeyPem);
  if (lic.expires && lic.expires < new Date().toISOString().slice(0, 10)) throw new Error(`هذا المفتاح انتهى في ${lic.expires}`);
  store.setSetting('license_key', String(key).replace(/\s/g, ''));
  store.masterAudit(null, 'license_activated', `${lic.plan} ${lic.name || ''} ${lic.expires || ''}`);
  return lic;
}

// العمليات التي تتوقف بعد انتهاء التجربة/الترخيص — العرض والتقارير والتصدير تبقى متاحة دائماً
function requireActive(store, action = '') {
  const s = status(store);
  if (!s.active) throw new Error(`${s.mode === 'trial' || s.mode === 'expired' ? 'انتهت فترة التجربة أو الترخيص' : 'الترخيص غير صالح'}. أدخل مفتاح ترخيص من صفحة «الترخيص». البيانات والتقارير متاحة دائماً.${action ? ' (' + action + ')' : ''}`);
  return s;
}

function checkClientLimit(store, currentCount) {
  const s = requireActive(store, 'إضافة عميل');
  if (s.maxClients != null && currentCount >= s.maxClients) throw new Error(`خطة ${PLANS[s.plan].ar} تسمح بـ ${s.maxClients} عملاء. رقِّ الترخيص لإضافة المزيد.`);
}

// ===== إصدار التراخيص (للمالك فقط) =====
// الصفحة تظهر فقط لمن فعّل ترخيص المالك، والإصدار نفسه مستحيل بدون المفتاح الخاص المطابق
const OWNER_IDS = ['2f8e1f557de4'];
function isOwner(store) {
  const st = status(store);
  return !!(st.license && OWNER_IDS.includes(st.license.id) && st.active);
}
function checkPrivateKey(pem) {
  let key;
  try { key = crypto.createPrivateKey(pem); } catch { throw new Error('هذا ليس ملف مفتاح خاص صالح'); }
  const probe = Buffer.from('kirjuri-owner-check');
  const ok = crypto.verify(null, probe, crypto.createPublicKey(PUBLIC_KEY), crypto.sign(null, probe, key));
  if (!ok) throw new Error('المفتاح الخاص لا يطابق هذا التطبيق');
  return pem;
}
function addMonths(date, months) {
  const d = new Date(date + 'T12:00:00Z');
  const day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}
function issueLicense({ name, email, plan, months }, pem, today = new Date().toISOString().slice(0, 10), from = today) {
  name = String(name || '').trim(); email = String(email || '').trim().toLowerCase();
  if (!name) throw new Error('اسم العميل مطلوب');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('عنوان الإيميل غير صحيح');
  if (!PLANS[plan]) throw new Error('خطة غير معروفة');
  const m = Number(months) || 0;
  if (m < 0 || m > 120) throw new Error('المدة بالأشهر غير صحيحة');
  const payload = { id: crypto.randomBytes(6).toString('hex'), name, email, plan, expires: m > 0 ? addMonths(from, m) : null, issued: today };
  return { payload, key: signLicense(payload, pem) };
}

module.exports = { OWNER_IDS, isOwner, checkPrivateKey, issueLicense, addMonths, PUBLIC_KEY, PLANS, TRIAL_DAYS, signLicense, parseLicense, status, activate, requireActive, checkClientLimit };
