// Kirjuri Pro — العملية الرئيسية في Electron
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const chokidar = require('chokidar');
const { Store, all, get, run } = require('./core/store');
const { Folders, NAMES } = require('./core/folders');
const { Intake } = require('./core/intake');
const { Ledger } = require('./core/ledger');
const { saveClient } = require('./core/clients');
const { validate, emptyDoc } = require('./core/ai');
const P = require('./core/providers');
const U = require('./core/usage');
const { MailIntake, Mailer, friendlyError, cleanSecret } = require('./core/email');
const { Bank } = require('./core/bank');
const F = require('./core/followup');
const { Assets, CATEGORIES } = require('./core/assets');
const ST = require('./core/statements');
const { Invoicing, invoiceHtml } = require('./core/invoicing');
const L = require('./core/license');
const I = require('./core/insights');
const QR = require('qrcode');
const MS = require('./core/msoauth');
const PR = require('./core/payroll');

let store, folders, intake, ledger, win, watcher, mail, mailer, bank, assets, invoicing, payroll, msAuth, msLogin = null;

// فتح الملفات للمستخدم (يُعطَّل في الاختبار الآلي لأن بيئة الاختبار بلا سطح مكتب)
const openForUser = (p) => (process.env.KJ_SMOKE ? Promise.resolve('') : shell.openPath(p));
const revealForUser = (p) => { if (!process.env.KJ_SMOKE) shell.showItemInFolder(p); };

// تحويل HTML إلى PDF بنافذة مخفية
async function pdfFromHtml(html, out) {
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const buf = await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, buf);
    return out;
  } finally {
    w.destroy();
  }
}

// للاختبار فقط: مسارات مؤقتة بدل سطح المكتب الحقيقي
if (process.env.KJ_HOME) {
  app.setPath('userData', path.join(process.env.KJ_HOME, 'userData'));
  app.setPath('desktop', path.join(process.env.KJ_HOME, 'Desktop'));
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

const notify = (clientId) => { if (win && !win.isDestroyed()) win.webContents.send('changed', { clientId }); };

function getSecret(name) {
  const v = store.isUnlocked() ? store.getSetting(name) : null;
  if (!v) return '';
  if (v.startsWith('ss:')) return safeStorage.decryptString(Buffer.from(v.slice(3), 'base64'));
  return v.slice(3);
}
function setSecret(name, value) {
  if (!value) return store.setSetting(name, '');
  const v = safeStorage.isEncryptionAvailable() ? 'ss:' + safeStorage.encryptString(value).toString('base64') : 'pl:' + value;
  store.setSetting(name, v);
}
const KEY_NAME = { claude: 'api_key', gemini: 'gemini_key' };
const aiProvider = () => (store.isUnlocked() && store.getSetting('ai_provider')) || 'claude';
const aiModel = (prov) => store.getSetting('ai_model_' + prov) || (prov === 'claude' && store.getSetting('ai_model')) || P.PROVIDERS[prov].default;
const getApiKey = () => getSecret(KEY_NAME[aiProvider()]);
const emailConfig = () => (store.isUnlocked() ? JSON.parse(store.getSetting('email_config') || 'null') : null);

// سحب الإيميل كل 5 دقائق، والمطالبة التلقائية كل ساعة
function startSchedulers() {
  setInterval(() => {
    const cfg = emailConfig();
    if (cfg && cfg.enabled && mail.configured()) mail.poll().catch((e) => console.error('mail', e.message));
  }, 5 * 60 * 1000);
  setInterval(() => autoChase().catch((e) => console.error('chase', e.message)), 60 * 60 * 1000);
}
async function autoChase() {
  if (!store.isUnlocked() || !mailer.configured()) return;
  for (const c of store.listClients().filter((c) => c.auto_chase)) {
    const info = F.missingDocs(store, c.id);
    if (!F.autoChaseDue(info)) continue;
    const msg = F.draftChase(store, c.id, info, info.chases.length + 1);
    if (!msg.to) continue;
    await mailer.send({ to: msg.to, subject: msg.subject, text: msg.body });
    F.logChase(store, c.id, info, msg, true);
    notify(c.id);
  }
}

function afterUnlock() {
  folders.ensure(store.listClients());
  try {
    require('./core/trial').anchorTrial(store, [
      path.join(process.env.LOCALAPPDATA || app.getPath('temp'), 'KirjuriPro', '.install'),
      path.join(folders.root, '.kirjuri'),
    ]);
  } catch (e) { console.error('trial', e); }
  try { store.backupTo(folders.p(NAMES.backup)); } catch (e) { console.error('backup', e); }
  intake.flushWaiting();
  intake.scanInbox();
  // سحب الإيميل فور الفتح بدل انتظار 5 دقائق
  setTimeout(() => {
    const cfg = emailConfig();
    if (cfg && cfg.enabled && mail.configured()) mail.poll().catch((e) => console.error('mail', e.message));
  }, 3000);
}

async function boot() {
  store = new Store(path.join(app.getPath('userData'), 'data'));
  await store.init();
  folders = new Folders(app.getPath('desktop'));
  folders.ensure();
  intake = new Intake({
    store, folders,
    extract: P.extract,
    getAi: () => { const provider = aiProvider(); return { provider, apiKey: getApiKey(), model: aiModel(provider) }; },
    onUsage: (u) => { try { U.logUsage(store, u); } catch (e) { console.error('usage', e); } },
    aiBlocked: () => (U.overBudget(store) ? 'تجاوزت الميزانية الشهرية للذكاء الاصطناعي، فأُوقفت القراءة. ارفع الميزانية من صفحة «الذكاء الاصطناعي» ثم اضغط «إعادة القراءة»' : null),
    onChange: notify,
  });
  ledger = new Ledger({ store, folders });
  bank = new Bank({ store });
  assets = new Assets({ store, ledger });
  ledger.afterApprove = (cid, did, doc) => assets.fromDocument(cid, did, doc);
  invoicing = new Invoicing({ store, ledger });
  payroll = new PR.Payroll({ store, ledger });
  msAuth = new MS.MsAuth({ getSecret, setSecret, getConfig: emailConfig });
  const isMs = () => (emailConfig() || {}).auth === 'ms';
  const cred = () => (isMs() ? (msAuth.connected() ? { accessToken: msAuth.accessToken() } : '') : getSecret('email_pass'));
  const prepare = async () => { if (isMs()) await msAuth.ensure(); };
  mail = new MailIntake({ store, folders, getConfig: emailConfig, getPassword: cred, prepare, onChange: notify });
  mailer = new Mailer({ getConfig: emailConfig, getPassword: cred, prepare });
  startSchedulers();

  watcher = chokidar.watch(folders.inbox, {
    ignoreInitial: true, depth: 1,
    awaitWriteFinish: { stabilityThreshold: 1500, pollInterval: 250 },
  });
  watcher.on('add', (f) => intake.enqueue(f));

  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 1100, minHeight: 700,
    title: 'Kirjuri Pro', autoHideMenuBar: true, backgroundColor: '#f6f7f9',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, plugins: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (process.env.KJ_SMOKE) win.webContents.once('did-finish-load', () => require('../test/smoke')(win, folders));
  else startUpdater();
}

// ===== التحديث التلقائي (من إصدارات GitHub) =====
const UPD = { state: 'idle', version: null, percent: 0, error: null, checked: null };
let updater = null;
function sendUpdate() { if (win && !win.isDestroyed()) win.webContents.send('update', { ...UPD, current: app.getVersion(), enabled: !!updater }); }
function startUpdater() {
  if (!app.isPackaged) return;
  try { ({ autoUpdater: updater } = require('electron-updater')); } catch (_) { return; }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = false; // لا يُثبَّت شيء قبل التحقق من التوقيع
  updater.on('checking-for-update', () => { Object.assign(UPD, { state: 'checking', error: null }); sendUpdate(); });
  updater.on('update-available', (i) => { Object.assign(UPD, { state: 'downloading', version: i.version, percent: 0 }); sendUpdate(); });
  updater.on('update-not-available', () => { Object.assign(UPD, { state: 'latest', checked: new Date().toISOString() }); sendUpdate(); });
  updater.on('download-progress', (p) => { UPD.percent = Math.round(p.percent || 0); sendUpdate(); });
  updater.on('update-downloaded', async (i) => {
    Object.assign(UPD, { state: 'verifying', version: i.version }); sendUpdate();
    try {
      const { net } = require('electron');
      const SIG = require('./core/updsig');
      const url = `https://github.com/sadeekkasem/kirjuri-pro-updates/releases/download/v${i.version}/Kirjuri-Pro-Setup-${i.version}.exe.sig.json`;
      const res = await net.fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('التحديث بلا توقيع صالح');
      await SIG.verifyUpdate(i.downloadedFile, i.version, await res.json());
      UPD.verified = i.version;
      updater.autoInstallOnAppQuit = true;
      Object.assign(UPD, { state: 'ready', percent: 100, error: null });
    } catch (e) {
      updater.autoInstallOnAppQuit = false;
      try { fs.unlinkSync(i.downloadedFile); } catch (_) {}
      Object.assign(UPD, { state: 'error', error: 'رُفض التحديث: ' + e.message });
      console.error('update verify', e);
    }
    sendUpdate();
  });
  updater.on('error', (e) => {
    const m = String((e && e.message) || e);
    if (/No published versions|404|latest\.yml/i.test(m)) Object.assign(UPD, { state: 'latest', error: null, checked: new Date().toISOString() });
    else Object.assign(UPD, { state: 'error', error: /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|net::/i.test(m) ? 'لا يوجد اتصال بالإنترنت' : m.split('\n')[0].slice(0, 200) });
    sendUpdate();
  });
  const check = () => updater.checkForUpdates().catch(() => {});
  setTimeout(check, 15000);
  setInterval(check, 6 * 3600 * 1000);
}

// ===== IPC: كل معالج يرجع {ok, data} أو {ok:false, error} =====
// الصلاحيات: المشاهد يقرأ فقط، وبعض الإجراءات للمدير وحده
const VIEWER_OK = new Set(('app:state settings:get ai:get ai:stats shell:openUrl assets:categories assets:list assets:preview assets:reconcile annual:get annual:pdf ' +
  'inv:next inv:customers inv:list inv:preview license:status docs:insights insights:anomalies assistant:ask client:card clients:list dashboard email:getConfig ' +
  'backup:list email:log bank:list bank:suggest followup:missing followup:draft docs:list docs:get docs:validate docs:empty unassigned:list vouchers:list periods:list ' +
  'accounts:list vat:rates audit:list reports:get reports:saveCsv shell:openRoot shell:openClientInbox shell:openFile dialog:pickFile users:me users:changeMyPassword ' +
  'payroll:settings payroll:employees payroll:list payroll:preview payroll:pdf payroll:summary app:updateStatus app:checkUpdate app:installUpdate owner:state').split(' '));
const ADMIN_ONLY = new Set(('ai:set ai:clearKey license:activate email:setConfig email:clearPass email:msStart email:msDisconnect backup:restore ' +
  'users:list users:add users:update users:resetPassword periods:unlock annual:close payroll:saveSettings owner:loadKey owner:issue owner:list owner:send owner:renew owner:summary owner:remind').split(' '));
function checkRole(name) {
  if (name.startsWith('auth:') || name === 'app:state' || !store || !store.isUnlocked() || !store.user) return;
  const r = store.user.role;
  if (ADMIN_ONLY.has(name) && r !== 'admin') throw new Error('هذا الإجراء للمدير فقط');
  if (r === 'viewer' && !VIEWER_OK.has(name)) throw new Error('صلاحيتك للعرض فقط');
}
function h(name, fn) {
  ipcMain.handle(name, async (_e, ...args) => {
    try { checkRole(name); return { ok: true, data: await fn(...args) }; } catch (err) { console.error(name, err); return { ok: false, error: err.message }; }
  });
}

const docView = (clientId, d) => {
  const doc = JSON.parse(d.final_json || d.extracted_json || 'null') || emptyDoc();
  return {
    id: d.id, status: d.status, source: d.source, file_name: d.file_name, file_path: d.file_path,
    fileUrl: d.file_path && fs.existsSync(d.file_path) ? pathToFileURL(d.file_path).href : null,
    received_at: d.received_at, ai_error: d.ai_error, reject_reason: d.reject_reason, voucher_id: d.voucher_id,
    edited: !!d.final_json, doc,
    check: validate(doc, store.vatRatesFor(doc.invoice_date)),
  };
};

h('app:state', () => ({ setup: store.isSetup(), unlocked: store.isUnlocked(), root: folders.root, version: app.getVersion(),
  users: store.isSetup() ? store.listUsers().filter((u) => !u.disabled).length : 0, user: store.user }));
h('auth:setup', (pw, username, display) => { store.setup(pw, username || 'admin', display); afterUnlock(); return true; });
h('auth:unlock', (pw, username) => {
  const ok = store.unlock(pw, username);
  if (ok) { store.masterAudit(null, 'login', store.user.username); afterUnlock(); }
  return ok;
});
// ===== المستخدمون =====
h('users:me', () => store.user);
h('app:updateStatus', () => ({ ...UPD, current: app.getVersion(), enabled: !!updater }));
h('app:checkUpdate', async () => { if (!updater) throw new Error('التحديث التلقائي يعمل في النسخة المثبّتة فقط'); await updater.checkForUpdates().catch(() => {}); return { ...UPD, current: app.getVersion(), enabled: true }; });
h('app:installUpdate', () => { if (!updater || UPD.state !== 'ready' || UPD.verified !== UPD.version) throw new Error('لا يوجد تحديث جاهز'); setImmediate(() => updater.quitAndInstall(false, true)); return true; });
h('users:list', () => store.listUsers());
h('users:add', (u) => { store.addUser(u); return true; });
h('users:update', (name, patch) => { store.updateUser(name, patch); return true; });
h('users:resetPassword', (name, pw) => { store.setPassword(name, pw); return true; });
h('users:changeMyPassword', (oldPw, newPw) => { store.setPassword(store.user.username, newPw, oldPw); return true; });
h('auth:lock', () => { ownerPem = null; store.lock(); return true; });

h('settings:get', () => ({ hasKey: !!getApiKey(), provider: aiProvider() }));

// ===== الذكاء الاصطناعي: المزوّد، المفاتيح، الاستهلاك =====
h('ai:get', () => ({
  provider: aiProvider(),
  providers: P.PROVIDERS,
  hasKey: { claude: !!getSecret('api_key'), gemini: !!getSecret('gemini_key') },
  model: { claude: aiModel('claude'), gemini: aiModel('gemini') },
  geminiTier: store.getSetting('gemini_tier', 'free'),
  budget: Number(store.getSetting('ai_budget_usd', '0')) || 0,
  stopOnBudget: store.getSetting('ai_stop_on_budget', '0') === '1',
  safeStorage: safeStorage.isEncryptionAvailable(),
  stats: U.monthStats(store),
}));
h('ai:set', (o) => {
  const clean = (k) => String(k || '').replace(/[\s\u00a0\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
  for (const prov of ['claude', 'gemini']) {
    const k = clean(o.keys && o.keys[prov]);
    if (k) {
      if (/[^\x21-\x7e]/.test(k)) throw new Error('المفتاح فيه حروف غير إنجليزية — بدّل لغة لوحة المفاتيح إلى ENG');
      if (prov === 'claude' && !k.startsWith('sk-ant-')) throw new Error('مفتاح Claude يبدأ بـ sk-ant- — هل وضعت مفتاح Gemini في خانة Claude؟');
      if (prov === 'gemini' && k.startsWith('sk-ant-')) throw new Error('هذا مفتاح Claude وليس Gemini');
      setSecret(KEY_NAME[prov], k);
    }
    if (o.models && o.models[prov]) store.setSetting('ai_model_' + prov, String(o.models[prov]).trim());
  }
  if (o.provider && P.PROVIDERS[o.provider]) store.setSetting('ai_provider', o.provider);
  if (o.geminiTier) store.setSetting('gemini_tier', o.geminiTier === 'paid' ? 'paid' : 'free');
  if (o.budget !== undefined) store.setSetting('ai_budget_usd', String(Math.max(0, Number(o.budget) || 0)));
  if (o.stopOnBudget !== undefined) store.setSetting('ai_stop_on_budget', o.stopOnBudget ? '1' : '0');
  store.masterAudit(null, 'ai_settings', JSON.stringify({ provider: o.provider, budget: o.budget }));
  return true;
});
h('ai:test', async (prov) => {
  const r = await P.testKey({ provider: prov, apiKey: getSecret(KEY_NAME[prov]) });
  if (r.ok && r.models && r.models.length) {
    const want = aiModel(prov);
    r.modelOk = r.models.includes(want);
    r.model = want;
  }
  return r;
});
h('ai:clearKey', (prov) => { setSecret(KEY_NAME[prov], ''); store.masterAudit(null, 'ai_key_cleared', prov); return true; });
h('ai:stats', (month) => U.monthStats(store, month));
h('shell:openUrl', (url) => {
  const allowed = [...Object.values(P.PROVIDERS).flatMap((p) => [p.keyUrl, p.billingUrl]), 'https://microsoft.com/devicelogin', 'https://www.microsoft.com/link', 'https://login.microsoft.com/device', 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade'];
  if (!allowed.includes(url)) throw new Error('رابط غير مسموح');
  return shell.openExternal(url);
});
// ===== الأصول والإهلاك =====
h('assets:categories', () => CATEGORIES);
h('assets:list', (clientId) => assets.list(clientId));
h('assets:add', (clientId, a) => { const id = assets.add(clientId, a); notify(clientId); return id; });
h('assets:preview', (clientId, year) => assets.preview(clientId, year));
h('assets:reconcile', (clientId, asOf) => assets.reconcile(clientId, asOf));
h('assets:run', (clientId, year) => { const r = assets.run(clientId, year); notify(clientId); return r; });
h('assets:undo', (clientId, year) => { const r = assets.undo(clientId, year); notify(clientId); return r; });
h('assets:dispose', (clientId, id, date) => { assets.dispose(clientId, id, date); return true; });

// ===== القوائم السنوية وإقفال السنة =====
h('annual:get', (clientId, year) => {
  const a = ST.annual(store, clientId, year);
  const dep = assets.preview(clientId, year);
  return { ...a, closed: ST.closedYears(store, clientId), deprPending: dep.items.length ? dep.total : 0 };
});
const tilinpaatosFile = (clientId, year) => {
  const c = store.getClient(clientId);
  return path.join(folders.reportsDir(c.folder, year), `Tilinpaatos_${year}.pdf`);
};
// ===== الرواتب =====
const payslipFile = (clientId, sl) => {
  const c = store.getClient(clientId);
  const dir = path.join(folders.reportsDir(c.folder, sl.slip.pay_date.slice(0, 4)), 'Palkat', sl.slip.period);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `Palkkalaskelma_${sl.slip.period}_${sl.emp.name.replace(/[^\w\-äöåÄÖÅ ]+/g, '').replace(/\s+/g, '_')}${sl.slip.status === 'cancelled' ? '_MITATOITY' : ''}.pdf`);
};
const makePayslipPdf = async (clientId, id) => { const sl = payroll.get(clientId, id); return { sl, file: await pdfFromHtml(PR.payslipHtml(sl, store.getClient(clientId)), payslipFile(clientId, sl)) }; };
h('payroll:settings', (cid) => payroll.settings(cid));
h('payroll:saveSettings', (cid, s) => payroll.saveSettings(cid, s));
h('payroll:employees', (cid) => payroll.employees(cid));
h('payroll:saveEmployee', (cid, emp) => { const id = payroll.saveEmployee(cid, emp); notify(cid); return id; });
h('payroll:preview', (cid, period, payDate, inputs) => payroll.preview(cid, period, payDate, inputs));
h('payroll:run', (cid, period, payDate, inputs) => { L.requireActive(store, 'ترحيل الرواتب'); const r = payroll.run(cid, period, payDate, inputs); notify(cid); return r; });
h('payroll:list', (cid, year) => payroll.list(cid, year));
h('payroll:cancel', (cid, id, date) => { const r = payroll.cancel(cid, id, date); notify(cid); return r; });
h('payroll:summary', (cid, month) => payroll.summary(cid, month));
h('payroll:pdf', async (cid, id) => { const { file } = await makePayslipPdf(cid, id); openForUser(file); return file; });
h('payroll:email', async (cid, id) => {
  const { sl, file } = await makePayslipPdf(cid, id);
  if (!sl.emp.email) throw new Error('لا يوجد إيميل للموظف');
  if (!mailer.configured()) throw new Error('إرسال الإيميل غير مضبوط');
  const c = store.getClient(cid);
  await mailer.send({ to: sl.emp.email, subject: `Palkkalaskelma ${sl.slip.period} — ${c.name}`,
    text: `Hei ${sl.emp.name},\n\nliitteenä palkkalaskelmasi kaudelta ${sl.slip.period} (maksupäivä ${sl.slip.pay_date.split('-').reverse().join('.')}).\n\nYstävällisin terveisin\n${c.name}`,
    attachments: [{ filename: path.basename(file), path: file }] });
  store.withClient(cid, (db) => run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('payslip_email','payslip',?,?)", [id, JSON.stringify({ to: sl.emp.email })]));
  return true;
});

h('annual:pdf', async (clientId, year, extra) => {
  const out = await pdfFromHtml(ST.tilinpaatosHtml(store.getClient(clientId), ST.annual(store, clientId, year), extra || {}), tilinpaatosFile(clientId, year));
  revealForUser(out);
  return out;
});
h('annual:close', async (clientId, year, extra) => {
  L.requireActive(store, 'إقفال السنة');
  const a = ST.closeYear(store, clientId, year);
  const out = await pdfFromHtml(ST.tilinpaatosHtml(store.getClient(clientId), a, extra || {}), tilinpaatosFile(clientId, year));
  notify(clientId);
  revealForUser(out);
  return out;
});

// ===== فواتير المبيعات =====
h('inv:next', (clientId) => invoicing.nextNumber(clientId));
h('inv:customers', (clientId) => invoicing.customers(clientId));
h('inv:list', (clientId) => invoicing.issued(clientId));
h('inv:preview', async (clientId, form) => {
  const b = invoicing.build(clientId, form);
  const out = await pdfFromHtml(invoiceHtml(b), path.join(app.getPath('temp'), `Kirjuri_esikatselu_${b.doc.invoice_number}.pdf`));
  await openForUser(out);
  return out;
});
h('inv:issue', async (clientId, form, sendEmail) => {
  L.requireActive(store, 'إصدار فاتورة');
  const b = invoicing.build(clientId, form);
  const tmp = await pdfFromHtml(invoiceHtml(b), path.join(app.getPath('temp'), `Lasku_${b.doc.invoice_number}.pdf`));
  const r = invoicing.issue(clientId, { ...form, number: b.doc.invoice_number }, tmp);
  try { fs.unlinkSync(tmp); } catch {}
  let emailed = false;
  if (sendEmail) {
    const to = String(form.customer?.email || '').trim();
    if (!to) throw new Error(`صدرت الفاتورة ${r.number} لكن لا يوجد إيميل للمشتري`);
    const c = store.getClient(clientId);
    await mailer.send({
      to, subject: `Lasku ${r.number} — ${c.name}`,
      text: `Hei,\n\nliitteenä lasku ${r.number}.\nSumma ${b.doc.totals.gross.toFixed(2).replace('.', ',')} €, eräpäivä ${b.doc.due_date.split('-').reverse().join('.')}, viite ${b.doc.reference}.\n\nYstävällisin terveisin,\n${c.name}`,
      attachments: [{ filename: `Lasku_${r.number}.pdf`, path: r.file }],
    });
    store.withClient(clientId, (db) => run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('invoice_emailed','document',?,?)", [r.docId, JSON.stringify({ to })]));
    emailed = true;
  }
  notify(clientId);
  return { number: r.number, file: r.file, emailed };
});

// ===== الترخيص =====
h('license:status', () => ({ ...L.status(store), plans: L.PLANS, trialDays: L.TRIAL_DAYS }));
h('license:activate', (key) => L.activate(store, key));
// ===== إصدار التراخيص (المالك فقط) =====
let ownerPem = null;
const needOwner = () => { if (!L.isOwner(store)) throw new Error('هذه الصفحة لصاحب التطبيق فقط'); };
const ISSUED_SQL = `CREATE TABLE IF NOT EXISTS issued_licenses (id TEXT PRIMARY KEY, name TEXT, email TEXT, plan TEXT, expires TEXT, issued TEXT, license_key TEXT, note TEXT, sent_at TEXT, created_at TEXT DEFAULT (datetime('now')))`;
const ISSUED_COLS = { price: 'REAL', reminded_at: 'TEXT', renewed_by: 'TEXT', renewed_from: 'TEXT' };
function ensureIssued(db) {
  db.exec(ISSUED_SQL);
  const have = new Set(all(db, 'PRAGMA table_info(issued_licenses)').map((c) => c.name));
  for (const [c, t] of Object.entries(ISSUED_COLS)) if (!have.has(c)) db.exec(`ALTER TABLE issued_licenses ADD COLUMN ${c} ${t}`);
}
const issuedDb = () => { ensureIssued(store.master); return store.master; };
const priceOf = (v) => { const n = Number(String(v ?? '').replace(',', '.')); if (v !== '' && v != null && (!Number.isFinite(n) || n < 0)) throw new Error('المبلغ غير صحيح'); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; };
function insertIssued(payload, key, o, from = null) {
  store.withMaster((db) => {
    ensureIssued(db);
    run(db, 'INSERT INTO issued_licenses(id,name,email,plan,expires,issued,license_key,note,price,renewed_from) VALUES(?,?,?,?,?,?,?,?,?,?)', [payload.id, payload.name, payload.email, payload.plan, payload.expires, payload.issued, key, String(o.note || '').trim(), priceOf(o.price), from]);
    if (from) run(db, 'UPDATE issued_licenses SET renewed_by=? WHERE id=?', [payload.id, from]);
  });
}
h('owner:state', () => ({ owner: L.isOwner(store), keyLoaded: !!ownerPem }));
h('owner:loadKey', async () => {
  needOwner();
  const r = await dialog.showOpenDialog(win, { title: 'اختر ملف المفتاح الخاص', filters: [{ name: 'PEM', extensions: ['pem', 'key', 'txt'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return false;
  ownerPem = L.checkPrivateKey(fs.readFileSync(r.filePaths[0], 'utf8'));
  return true;
});
h('owner:forgetKey', () => { ownerPem = null; return true; });
h('owner:issue', (o) => {
  needOwner();
  if (!ownerPem) throw new Error('اختر ملف المفتاح الخاص أولاً');
  priceOf(o.price);
  const { payload, key } = L.issueLicense(o, ownerPem);
  insertIssued(payload, key, o);
  store.masterAudit(null, 'license_issue', `${payload.name} ${payload.plan} ${payload.expires || 'never'}`);
  return { ...payload, key };
});
// تجديد: مفتاح جديد لنفس العميل، يبدأ من تاريخ انتهاء القديم إن لم يكن قد انتهى
h('owner:renew', (id, o = {}) => {
  needOwner();
  if (!ownerPem) throw new Error('اختر ملف المفتاح الخاص أولاً');
  const r = get(issuedDb(), 'SELECT * FROM issued_licenses WHERE id=?', [id]);
  if (!r) throw new Error('الترخيص غير موجود');
  if (r.renewed_by) throw new Error('هذا الترخيص جُدّد مسبقاً');
  const today = new Date().toISOString().slice(0, 10);
  const start = r.expires && r.expires > today ? r.expires : today;
  priceOf(o.price);
  const { payload, key } = L.issueLicense({ name: r.name, email: r.email, plan: o.plan || r.plan, months: o.months ?? 12 }, ownerPem, today, start);
  insertIssued(payload, key, { note: o.note || `تجديد ${r.expires || ''}`.trim(), price: o.price }, r.id);
  store.masterAudit(null, 'license_renew', `${r.name} → ${payload.expires || 'never'}`);
  return { ...payload, key };
});
if (process.env.KJ_SMOKE) global.__seedOwner = () => store.withMaster((db) => {
  ensureIssued(db);
  const d = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const rows = [['a1', 'Tilitoimisto Laine', 'info@laine.fi', 'pro', d(12), 199], ['a2', 'Kirjanpito Nieminen', 'toimisto@nieminen.fi', 'office', d(200), 499], ['a3', 'Ravintola Alsham Oy', 'alsham@example.fi', 'starter', d(-20), 79]];
  for (const r of rows) run(db, 'INSERT OR IGNORE INTO issued_licenses(id,name,email,plan,expires,issued,license_key,price) VALUES(?,?,?,?,?,?,?,?)', [r[0], r[1], r[2], r[3], r[4], d(-300), 'KJR1-demo', r[5]]);
});
h('owner:summary', () => {
  needOwner();
  const db = issuedDb();
  const today = new Date().toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const cur = all(db, 'SELECT * FROM issued_licenses WHERE renewed_by IS NULL');
  const year = today.slice(0, 4);
  return {
    customers: new Set(cur.map((r) => (r.email || r.name).toLowerCase())).size,
    active: cur.filter((r) => !r.expires || r.expires >= today).length,
    expired: cur.filter((r) => r.expires && r.expires < today).length,
    expiring: cur.filter((r) => r.expires && r.expires >= today && r.expires <= soon).sort((a, b) => a.expires.localeCompare(b.expires)),
    lapsed: cur.filter((r) => r.expires && r.expires < today).sort((a, b) => b.expires.localeCompare(a.expires)).slice(0, 20),
    revenue: get(db, 'SELECT COALESCE(SUM(price),0) s FROM issued_licenses').s,
    revenueYear: get(db, 'SELECT COALESCE(SUM(price),0) s FROM issued_licenses WHERE substr(created_at,1,4)=?', [year]).s,
    year,
  };
});
h('owner:remind', async (id) => {
  needOwner();
  const r = get(issuedDb(), 'SELECT * FROM issued_licenses WHERE id=?', [id]);
  if (!r) throw new Error('الترخيص غير موجود');
  if (!r.email) throw new Error('لا يوجد إيميل لهذا العميل');
  if (!mailer.configured()) throw new Error('إرسال الإيميل غير مضبوط');
  const exp = r.expires ? r.expires.split('-').reverse().join('.') : '';
  const past = r.expires && r.expires < new Date().toISOString().slice(0, 10);
  await mailer.send({ to: r.email, subject: past ? 'Kirjuri Pro — lisenssi on päättynyt / انتهى الترخيص' : 'Kirjuri Pro — lisenssin uusiminen / تجديد الترخيص',
    text: `Hei ${r.name},\n\n${past ? `Kirjuri Pro -lisenssisi päättyi ${exp}. Tietosi ovat tallessa ja raportit käytettävissä, mutta kirjaus ja laskutus on estetty.` : `Kirjuri Pro -lisenssisi päättyy ${exp}.`}\nUusi lisenssi vastaamalla tähän viestiin.\n\n` +
      `مرحباً ${r.name}،\n${past ? `انتهى ترخيص Kirjuri Pro بتاريخ ${exp}. بياناتك محفوظة والتقارير متاحة، لكن الترحيل والفوترة متوقفان.` : `ينتهي ترخيص Kirjuri Pro بتاريخ ${exp}.`}\nللتجديد ردّ على هذه الرسالة.\n` });
  store.withMaster((db) => run(db, "UPDATE issued_licenses SET reminded_at=datetime('now') WHERE id=?", [id]));
  return true;
});
h('owner:list', () => { needOwner(); return all(issuedDb(), 'SELECT * FROM issued_licenses ORDER BY created_at DESC'); });
h('owner:send', async (id) => {
  needOwner();
  const r = get(issuedDb(), 'SELECT * FROM issued_licenses WHERE id=?', [id]);
  if (!r) throw new Error('الترخيص غير موجود');
  if (!r.email) throw new Error('لا يوجد إيميل لهذا العميل');
  if (!mailer.configured()) throw new Error('إرسال الإيميل غير مضبوط');
  const plan = { starter: 'Starter (5)', pro: 'Pro (25)', office: 'Office' }[r.plan] || r.plan;
  const exp = r.expires ? r.expires.split('-').reverse().join('.') : '—';
  await mailer.send({ to: r.email, subject: 'Kirjuri Pro — lisenssiavain / مفتاح الترخيص',
    text: `Hei ${r.name},\n\nKiitos Kirjuri Pro -tilauksesta. Lisenssisi:\nPaketti: ${plan}\nVoimassa: ${exp}\n\nAktivointi: avaa Kirjuri Pro → «Lisenssi» → liitä avain → «Aktivoi».\n\n` +
      `مرحباً ${r.name}،\nشكراً لاشتراكك في Kirjuri Pro. للتفعيل: افتح التطبيق ← «الترخيص» ← الصق المفتاح ← «تفعيل».\n\n${r.license_key}\n\nAsennus / التحميل:\nhttps://github.com/sadeekkasem/kirjuri-pro-updates/releases/latest\n` });
  store.withMaster((db) => run(db, "UPDATE issued_licenses SET sent_at=datetime('now') WHERE id=?", [id]));
  return true;
});

// ===== التنبيهات =====
h('docs:insights', (clientId, doc, docId) => I.docInsights(store, clientId, doc, docId));
h('insights:anomalies', (clientId) => I.anomalies(store, clientId, 90));

// ===== المساعد الذكي: أسئلة عن دفاتر العميل =====
h('assistant:ask', async (clientId, question, history = []) => {
  const q = String(question || '').trim();
  if (!q) throw new Error('اكتب سؤالك');
  const provider = aiProvider();
  const apiKey = getApiKey();
  if (!apiKey) throw new Error('أضف مفتاح الذكاء الاصطناعي من صفحة «الذكاء الاصطناعي»');
  if (U.overBudget(store)) throw new Error('تجاوزت الميزانية الشهرية للذكاء الاصطناعي');
  const ctx = I.assistantContext(store, clientId);
  const hist = history.slice(-4).map((h) => `س: ${h.q}\nج: ${h.a}`).join('\n\n');
  const prompt = `${ctx}\n\n${hist ? '## المحادثة السابقة\n' + hist + '\n\n' : ''}## السؤال\n${q}`;
  try {
    const r = await P.ask({ provider, apiKey, model: aiModel(provider), system: I.ASSISTANT_SYSTEM, prompt });
    U.logUsage(store, { provider, model: r.model, clientId, file: 'سؤال للمساعد', usage: r.usage, ok: true });
    return { answer: r.text, model: r.model };
  } catch (e) {
    U.logUsage(store, { provider, model: aiModel(provider), clientId, file: 'سؤال للمساعد', usage: e.usage, ok: false, error: e.message });
    throw e;
  }
});

// ===== إشعار دائن =====
h('inv:credit', async (clientId, docId, reason, sendEmail) => {
  L.requireActive(store, 'إشعار دائن');
  const form = invoicing.creditForm(clientId, docId, { reason });
  const b = invoicing.build(clientId, form);
  const tmp = await pdfFromHtml(invoiceHtml(b), path.join(app.getPath('temp'), `Hyvityslasku_${b.doc.invoice_number}.pdf`));
  const r = invoicing.credit(clientId, docId, { reason, date: form.date }, tmp);
  try { fs.unlinkSync(tmp); } catch {}
  let emailed = false;
  if (sendEmail && form.customer.email) {
    const c = store.getClient(clientId);
    await mailer.send({ to: form.customer.email, subject: `Hyvityslasku ${r.number} (lasku ${form.creditOf}) — ${c.name}`,
      text: `Hei,\n\nliitteenä hyvityslasku ${r.number} laskulle ${form.creditOf}.\n\nYstävällisin terveisin,\n${c.name}`,
      attachments: [{ filename: `Hyvityslasku_${r.number}.pdf`, path: r.file }] });
    emailed = true;
  }
  notify(clientId);
  return { number: r.number, file: r.file, emailed };
});

// ===== بطاقة الإرسال QR للعميل =====
h('client:card', async (clientId) => {
  const c = store.getClient(clientId);
  const cfg = emailConfig();
  if (!cfg || !cfg.user) throw new Error('اضبط إيميل الفواتير أولاً من صفحة «الإيميل»');
  const mailto = `mailto:${cfg.user}?subject=${encodeURIComponent('Laskut / ' + c.name)}`;
  const svg = await QR.toString(mailto, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  const T = {
    fi: ['Lähetä tositteet', 'Ota kuva kuitista tai laskusta ja lähetä se tähän osoitteeseen:', 'Skannaa QR-koodi puhelimella — sähköposti avautuu valmiina.', `Toimita kuukauden tositteet viimeistään kuun ${c.doc_deadline_day}. päivänä.`],
    ar: ['أرسل فواتيرك', 'صوّر الإيصال أو الفاتورة وأرسلها إلى هذا العنوان:', 'امسح رمز QR بالهاتف فتفتح رسالة جاهزة.', `أرسل أوراق كل شهر قبل اليوم ${c.doc_deadline_day} من الشهر التالي.`],
    en: ['Send your receipts', 'Take a photo of the receipt or invoice and send it to:', 'Scan the QR code with your phone — the email opens ready.', `Send each month's documents by day ${c.doc_deadline_day} of the next month.`],
  }[c.language || 'fi'];
  const rtl = c.language === 'ar';
  const html = `<!DOCTYPE html><html dir="${rtl ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><style>@page{size:A4;margin:20mm}body{font-family:Arial,Tahoma,sans-serif;text-align:center;color:#111}
    h1{font-size:30pt;margin:10mm 0 4mm}.c{font-size:14pt;color:#444}.mail{font-size:22pt;font-weight:bold;margin:8mm 0;direction:ltr}.qr{width:95mm;margin:6mm auto}.qr svg{width:100%;height:auto}p{font-size:13pt}</style></head>
    <body><h1>${T[0]}</h1><div class="c">${c.name.replace(/</g, '')}</div><p>${T[1]}</p><div class="mail">${cfg.user}</div><div class="qr">${svg}</div><p>${T[2]}</p><p>${T[3]}</p></body></html>`;
  const out = path.join(folders.reportsDir(c.folder, new Date().getFullYear()), `Lahetyskortti_${c.folder}.pdf`);
  await pdfFromHtml(html, out);
  openForUser(out);
  return out;
});

h('docs:reread', async (clientId, id) => { const d = await intake.reread(clientId, id); notify(clientId); return d; });

h('clients:list', () => store.listClients().map((c) => {
  const db = store.client(c.id);
  return { ...c, review: get(db, "SELECT COUNT(*) n FROM documents WHERE status='review'").n };
}));
h('clients:save', (data) => {
  if (!data.id) L.checkClientLimit(store, store.listClients().length);
  const id = saveClient(store, folders, data); notify(id); return id;
});

h('dashboard', () => ({
  clients: ledger.dashboard().map((c) => { const m = F.missingDocs(store, c.id); return { ...c, missing: m.items.length, overdue: m.overdue && m.items.length > 0, alerts: I.anomalies(store, c.id, 30).filter((a) => a.level === 'warning').length }; }),
  license: L.status(store),
  unassigned: get(store.master, "SELECT COUNT(*) n FROM unassigned WHERE status='open'").n,
  calendar: F.taxCalendar(store),
  ai: (() => { const s = U.monthStats(store); return { cost: s.cost, budget: s.budget, pct: s.pct, requests: s.requests, provider: aiProvider() }; })(),
}));

// ===== الإيميل =====
h('email:getConfig', () => ({ config: emailConfig() || {}, hasPass: !!getSecret('email_pass'), msConnected: !!(msAuth && msAuth.connected()), lastRun: mail.lastRun, lastError: mail.lastError }));
h('email:setConfig', (cfg, pass) => {
  const user = String(cfg.user || '').replace(/[\s\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').toLowerCase();
  if (user && !/^[^@\s]+@[\w.-]+\.[a-z]{2,}$/i.test(user)) throw new Error('عنوان الإيميل غير صحيح');
  if (user && (!String(cfg.imap_host || '').trim() || !String(cfg.smtp_host || '').trim())) throw new Error('اكتب اسم خادم IMAP وخادم SMTP (اضغط زر Gmail لملئهما)');
  const clean = {
    user,
    accept_unknown: !!cfg.accept_unknown, from_name: String(cfg.from_name || '').trim(), mailbox: String(cfg.mailbox || 'INBOX').trim(),
    imap_host: String(cfg.imap_host || '').trim(), imap_port: Number(cfg.imap_port) || 993,
    smtp_host: String(cfg.smtp_host || '').trim(), smtp_port: Number(cfg.smtp_port) || 465, enabled: !!cfg.enabled,
    auth: cfg.auth === 'ms' ? 'ms' : 'password', ms_client_id: String(cfg.ms_client_id || '').trim(), ms_tenant: String(cfg.ms_tenant || '').trim() || 'common',
  };
  if (clean.auth === 'ms') Object.assign(clean, MS.MS_HOSTS);
  store.setSetting('email_config', JSON.stringify(clean));
  if (pass !== undefined && pass !== null && String(pass).trim() !== '') setSecret('email_pass', cleanSecret(pass));
  store.masterAudit(null, 'email_config', clean.user);
  return true;
});
h('email:test', async () => {
  const out = {};
  const ms = (emailConfig() || {}).auth === 'ms';
  if (ms && !msAuth.connected()) return { imap: 'خطأ: حساب Microsoft غير مربوط', smtp: 'خطأ: حساب Microsoft غير مربوط' };
  if (!ms && !getSecret('email_pass')) return { imap: 'خطأ: لا توجد كلمة مرور محفوظة', smtp: 'خطأ: لا توجد كلمة مرور محفوظة' };
  if (ms) { try { await msAuth.ensure(); } catch (e) { return { imap: 'خطأ: ' + e.message, smtp: 'خطأ: ' + e.message }; } }
  try { await mailer.verify(); out.smtp = 'يعمل'; } catch (e) { out.smtp = 'خطأ: ' + friendlyError(e, 'smtp'); }
  try { const c = mail.clientFactory(emailConfig(), mail.getPassword()); await c.connect(); await c.logout(); out.imap = 'يعمل'; } catch (e) { out.imap = 'خطأ: ' + friendlyError(e, 'imap'); }
  return out;
});
h('email:poll', () => mail.poll().catch((e) => { throw new Error(friendlyError(e, 'imap')); }));
// تسجيل الدخول بحساب Microsoft 365 / Outlook (رمز الجهاز)
h('email:msStart', async (clientId, tenant) => {
  const info = await MS.startDeviceCode({ clientId, tenant });
  const job = { cancelled: false };
  msLogin = job;
  job.promise = MS.pollDeviceToken({ clientId, tenant, deviceCode: info.device_code, interval: info.interval, expiresIn: info.expires_in, isCancelled: () => job.cancelled })
    .then((tok) => {
      msAuth.saveTokens(tok);
      const user = MS.userFromIdToken(tok);
      const cfg = { ...(emailConfig() || {}), ...MS.MS_HOSTS, auth: 'ms', ms_client_id: clientId.trim(), ms_tenant: tenant || 'common' };
      if (user) cfg.user = user;
      if (!cfg.mailbox) cfg.mailbox = 'INBOX';
      store.setSetting('email_config', JSON.stringify(cfg));
      store.masterAudit(null, 'email_ms_connected', cfg.user || '');
      return { ok: true, user: cfg.user };
    });
  job.promise.catch(() => {});
  return { user_code: info.user_code, verification_uri: info.verification_uri, expires_in: info.expires_in };
});
h('email:msWait', async () => { if (!msLogin) throw new Error('لم يبدأ تسجيل الدخول'); return msLogin.promise; });
h('email:msCancel', () => { if (msLogin) msLogin.cancelled = true; return true; });
h('email:msDisconnect', () => { msAuth.clear(); store.masterAudit(null, 'email_ms_disconnected', ''); return true; });
h('email:clearPass', () => { setSecret('email_pass', ''); store.masterAudit(null, 'email_pass_cleared', ''); return true; });

// ===== الاسترجاع من نسخة احتياطية =====
h('backup:list', () => {
  const dir = folders.p(NAMES.backup);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && fs.existsSync(path.join(dir, d, 'vault.json')))
    .sort().reverse().map((d) => ({ date: d, clients: fs.existsSync(path.join(dir, d, 'clients')) ? fs.readdirSync(path.join(dir, d, 'clients')).length : 0 }));
});
h('backup:restore', (date) => {
  const src = folders.p(NAMES.backup, String(date));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !fs.existsSync(path.join(src, 'vault.json')) || !fs.existsSync(path.join(src, 'master.db.enc'))) throw new Error('النسخة غير مكتملة');
  store.lock();
  const dataDir = store.dataDir;
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const old = dataDir + '_before_restore_' + stamp; // البيانات الحالية لا تُحذف
  if (fs.existsSync(dataDir)) fs.renameSync(dataDir, old);
  fs.cpSync(src, dataDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'clients'), { recursive: true });
  return { kept: old };
});
h('email:log', () => mail.recent(100));

// ===== البنك =====
h('bank:import', async (clientId) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'كشف حساب', extensions: ['csv', 'txt', 'xml'] }] });
  if (r.canceled) return null;
  const buf = fs.readFileSync(r.filePaths[0]);
  let text = buf.toString('utf8');
  if (text.includes('\uFFFD')) text = buf.toString('latin1'); // بعض البنوك تصدّر ISO-8859-1
  const res = bank.import(clientId, text, path.basename(r.filePaths[0]));
  notify(clientId);
  return res;
});
h('bank:list', (clientId, status) => bank.list(clientId, status));
h('bank:suggest', (clientId) => bank.suggest(clientId));
h('bank:confirm', (clientId, txId, docId) => { const v = bank.confirm(clientId, txId, docId); notify(clientId); return v; });
h('bank:postDirect', (clientId, txId, account, note) => { const v = bank.postDirect(clientId, txId, account, note); notify(clientId); return v; });
h('bank:ignore', (clientId, txId, note) => { bank.ignore(clientId, txId, note); notify(clientId); return true; });

// ===== النواقص والمطالبة =====
h('followup:missing', (clientId) => F.missingDocs(store, clientId));
h('followup:draft', (clientId) => { const info = F.missingDocs(store, clientId); return { ...F.draftChase(store, clientId, info, info.chases.length + 1), canSend: mailer.configured() }; });
h('followup:send', async (clientId, msg) => {
  if (!msg.to) throw new Error('لا يوجد عنوان إيميل للعميل. أضفه من «بيانات العميل»');
  const info = F.missingDocs(store, clientId);
  await mailer.send({ to: msg.to, subject: msg.subject, text: msg.body });
  F.logChase(store, clientId, info, { ...msg, level: info.chases.length + 1 });
  notify(clientId);
  return true;
});
h('followup:markSent', (clientId, msg) => {
  const info = F.missingDocs(store, clientId);
  F.logChase(store, clientId, info, { ...msg, level: info.chases.length + 1 });
  return true;
});

h('docs:list', (clientId, status) => {
  const db = store.client(clientId);
  const rows = status ? all(db, 'SELECT * FROM documents WHERE status=? ORDER BY id DESC LIMIT 500', [status]) : all(db, 'SELECT * FROM documents ORDER BY id DESC LIMIT 500');
  return rows.map((d) => docView(clientId, d));
});
h('docs:get', (clientId, id) => docView(clientId, get(store.client(clientId), 'SELECT * FROM documents WHERE id=?', [id])));
h('docs:validate', (doc) => validate(doc, store.vatRatesFor(doc.invoice_date)));
h('docs:saveDraft', (clientId, id, doc) => { ledger.saveDraft(clientId, id, doc); notify(clientId); return true; });
h('docs:approve', (clientId, id, doc) => { L.requireActive(store, 'الترحيل'); const v = ledger.approve(clientId, id, doc); notify(clientId); return v; });
h('docs:reject', (clientId, id, reason) => { ledger.reject(clientId, id, reason); notify(clientId); return true; });
h('docs:manual', (clientId, doc, attachPath) => { const id = ledger.createManual(clientId, doc, attachPath); notify(clientId); return id; });
h('docs:empty', (type) => emptyDoc(type));

h('unassigned:list', () => all(store.master, "SELECT * FROM unassigned WHERE status='open' ORDER BY id DESC").map((u) => ({
  ...u, fileUrl: fs.existsSync(u.file_path) ? pathToFileURL(u.file_path).href : null, raw: JSON.parse(u.extracted_json || 'null'),
})));
h('unassigned:assign', (id, clientId, role) => { const r = intake.assign(id, clientId, role); notify(clientId); return r; });

h('vouchers:list', (clientId, from, to) => {
  const db = store.client(clientId);
  const vs = all(db, 'SELECT * FROM vouchers WHERE date>=? AND date<=? ORDER BY number DESC', [from, to]);
  const ls = all(db, `SELECT l.*, a.name_ar FROM lines l LEFT JOIN accounts a ON a.number=l.account JOIN vouchers v ON v.id=l.voucher_id WHERE v.date>=? AND v.date<=? ORDER BY l.id`, [from, to]);
  return vs.map((v) => ({ ...v, lines: ls.filter((l) => l.voucher_id === v.id) }));
});
h('vouchers:reverse', (clientId, id, date) => { const r = ledger.reverse(clientId, id, date); notify(clientId); return r; });

h('periods:list', (clientId) => all(store.client(clientId), 'SELECT * FROM locked_periods ORDER BY period DESC'));
h('periods:lock', (clientId, p) => ledger.lockPeriod(clientId, p));
h('periods:unlock', (clientId, p) => ledger.unlockPeriod(clientId, p));

h('accounts:list', (clientId) => all(store.client(clientId), 'SELECT * FROM accounts ORDER BY number'));
h('accounts:save', (clientId, a) => {
  if (!/^\d{3,6}$/.test(String(a.number))) throw new Error('رقم الحساب أرقام فقط (3–6)');
  if (!['asset', 'liability', 'equity', 'revenue', 'expense'].includes(a.type)) throw new Error('نوع الحساب غير صحيح');
  store.withClient(clientId, (db) => {
    run(db, 'INSERT INTO accounts(number,name_fi,name_ar,type,vat_deductible,active) VALUES(?,?,?,?,?,?) ON CONFLICT(number) DO UPDATE SET name_fi=excluded.name_fi,name_ar=excluded.name_ar,type=excluded.type,vat_deductible=excluded.vat_deductible,active=excluded.active',
      [String(a.number), a.name_fi || '', a.name_ar || '', a.type, a.vat_deductible ? 1 : 0, a.active === 0 ? 0 : 1]);
    run(db, "INSERT INTO audit(action,entity,after_json) VALUES('account_save','account',?)", [JSON.stringify(a)]);
  });
  return true;
});

h('vat:rates', (date) => store.vatRatesFor(date));
h('audit:list', (clientId) => all(store.client(clientId), 'SELECT * FROM audit ORDER BY id DESC LIMIT 300'));

h('reports:get', (clientId, kind, from, to) => {
  if (kind === 'tb') return ledger.trialBalance(clientId, from, to);
  if (kind === 'pl') return ledger.profitLoss(clientId, from, to);
  if (kind === 'bs') return ledger.balanceSheet(clientId, to);
  if (kind === 'vat') return ledger.vatSummary(clientId, from, to);
  throw new Error('تقرير غير معروف');
});
// خلية CSV آمنة: نص يبدأ بـ = + - @ يُعامل في Excel كمعادلة، فنسبقه بعلامة '
function csvCell(v) {
  let t = String(v ?? '');
  if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(t) && !/^-?\d+([.,]\d+)?$/.test(t)) t = "'" + t;
  return `"${t.replace(/"/g, '""')}"`;
}
h('reports:saveCsv', (clientId, name, rows) => {
  const client = store.getClient(clientId);
  const dir = folders.reportsDir(client.folder, new Date().getFullYear());
  fs.mkdirSync(dir, { recursive: true });
  const csv = '\ufeff' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n');
  const file = path.join(dir, `${String(name || 'raportti').replace(/[^\w\-. äöåÄÖÅ\u0600-\u06FF]+/g, '_').slice(0, 80)}.csv`);
  fs.writeFileSync(file, csv);
  revealForUser(file);
  return file;
});

h('shell:openRoot', (sub) => shell.openPath(sub ? folders.p(sub) : folders.root));
h('shell:openClientInbox', (clientId) => shell.openPath(folders.p(NAMES.inbox, store.getClient(clientId).folder)));
h('shell:openFile', (p) => shell.openPath(p));
h('dialog:pickFile', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'فواتير', extensions: ['pdf', 'jpg', 'jpeg', 'png', 'webp'] }] });
  return r.canceled ? null : r.filePaths[0];
});

app.whenReady().then(boot);
app.on('before-quit', () => { try { store && store.lock(); } catch (e) { console.error(e); } if (watcher) watcher.close(); });
app.on('window-all-closed', () => app.quit());
