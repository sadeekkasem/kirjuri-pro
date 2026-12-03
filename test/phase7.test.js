// اختبارات 0.7: الرواتب + تعدد المستخدمين
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { Store, all, get } = require('../src/core/store');
const { deriveKey, encrypt } = require('../src/core/crypto');
const { Folders } = require('../src/core/folders');
const { Ledger } = require('../src/core/ledger');
const { saveClient } = require('../src/core/clients');
const PR = require('../src/core/payroll');
const ST = require('../src/core/statements');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kjr7-'));
const ok = (n) => console.log('✓', n);

(async () => {
  // ===== 1) ترحيل خزنة قديمة (v1) إلى مستخدمين =====
  const d1 = path.join(tmp, 'legacy');
  const s1 = new Store(d1); await s1.init();
  fs.mkdirSync(d1, { recursive: true });
  const salt = Buffer.alloc(16, 7);
  const k1 = deriveKey('vanha-salasana', salt);
  fs.writeFileSync(s1.configPath, JSON.stringify({ version: 1, salt: salt.toString('base64'), verifier: encrypt(Buffer.from('kirjuri-ok'), k1).toString('base64') }));
  // ملف رئيسي مشفّر بالمفتاح القديم
  s1.key = k1; s1._openMaster(); s1.setSetting('x', 'keep'); s1.lock();
  assert.strictEqual(s1.unlock('wrong-pass'), false);
  assert.strictEqual(s1.unlock('vanha-salasana'), true);
  assert.strictEqual(s1.getSetting('x'), 'keep');
  assert.strictEqual(s1.user.username, 'admin');
  assert.strictEqual(JSON.parse(fs.readFileSync(s1.configPath)).users.length, 1);
  s1.lock();
  assert.strictEqual(s1.unlock('vanha-salasana', 'admin'), true);
  ok('ترحيل كلمة المرور القديمة إلى مستخدم admin دون إعادة تشفير');

  // ===== 2) مستخدمون وصلاحيات =====
  s1.addUser({ username: 'Maria', display: 'Maria K', role: 'accountant', password: 'maria-pass-1' });
  s1.addUser({ username: 'katsoja', role: 'viewer', password: 'viewer-pass-1' });
  assert.throws(() => s1.addUser({ username: 'maria', role: 'viewer', password: 'xxxxxxxx' }), /موجود/);
  assert.throws(() => s1.addUser({ username: 'ab cd', role: 'viewer', password: 'xxxxxxxx' }), /اسم المستخدم/);
  assert.throws(() => s1.updateUser('admin', { role: 'viewer' }), /مدير/);
  s1.lock();
  assert.strictEqual(s1.unlock('maria-pass-1', 'maria'), true);
  assert.strictEqual(s1.user.role, 'accountant');
  assert.strictEqual(s1.getSetting('x'), 'keep');
  assert.throws(() => s1.addUser({ username: 'z1', role: 'viewer', password: 'xxxxxxxx' }), /للمدير/);
  s1.setPassword('maria', 'uusi-pass-22', 'maria-pass-1');
  assert.throws(() => s1.setPassword('maria', 'abcdefgh1', 'wrong'), /الحالية/);
  s1.masterAudit(null, 'test_action', '');
  assert.strictEqual(get(s1.master, "SELECT user FROM audit WHERE action='test_action'").user, 'maria');
  s1.lock();
  assert.strictEqual(s1.unlock('maria-pass-1', 'maria'), false);
  assert.strictEqual(s1.unlock('uusi-pass-22', 'maria'), true);
  s1.lock();
  s1.unlock('vanha-salasana', 'admin');
  s1.updateUser('katsoja', { disabled: true });
  s1.setPassword('maria', 'admin-reset-1'); // المدير يعيد التعيين
  s1.lock();
  assert.throws(() => s1.unlock('viewer-pass-1', 'katsoja'), /موقوف/);
  assert.strictEqual(s1.unlock('admin-reset-1', 'maria'), true);
  s1.lock();
  ok('إضافة مستخدمين، أدوار، تغيير وإعادة تعيين كلمة المرور، إيقاف حساب، اسم المستخدم في السجل');

  // ===== 3) الإعداد الجديد =====
  const store = new Store(path.join(tmp, 'data')); await store.init();
  store.setup('salasana123', 'Sadeek', 'Sadeek');
  assert.strictEqual(store.user.username, 'sadeek');
  store.lock(); assert.strictEqual(store.unlock('salasana123'), true);
  const folders = new Folders(path.join(tmp, 'Desktop')); folders.ensure();
  const ledger = new Ledger({ store, folders });
  const cid = saveClient(store, folders, { name: 'Ravintola Testi Oy', business_id: '1234567-1', vat_period: 'monthly' });
  const pay = new PR.Payroll({ store, ledger });

  // ===== 4) الحساب =====
  assert.strictEqual(PR.birthFromHetu('131052-308T'), '1952-10-13');
  assert.strictEqual(PR.validHetu('131052-308T'), true);
  assert.strictEqual(PR.validHetu('131052-308X'), false);
  assert.throws(() => pay.saveEmployee(cid, { name: 'X', hetu: '131052-308X' }), /henkilötunnus/);
  const e1 = pay.saveEmployee(cid, { name: 'Aino Virtanen', birth_date: '1990-05-01', pay_type: 'monthly', salary: 3000, tax_pct: 20, tax_pct_extra: 40, tax_limit: 40000, email: 'aino@example.fi', iban: 'FI21 1234 5600 0007 85' });
  const e2 = pay.saveEmployee(cid, { name: 'Matti Mäki', birth_date: '1958-03-10', pay_type: 'hourly', hourly_rate: 15, tax_pct: 10 });
  const e3 = pay.saveEmployee(cid, { name: 'Nuori Työntekijä', birth_date: '2010-06-01', pay_type: 'hourly', hourly_rate: 12, tax_pct: 0 });
  const prev = pay.preview(cid, '2026-03', '2026-03-31', [{ employeeId: e1 }, { employeeId: e2, hours: 80, extra: 50 }, { employeeId: e3, hours: 20 }]);
  const a = prev[0];
  assert.deepStrictEqual([a.gross, a.tax, a.tyel_emp, a.unemp_emp, a.net], [3000, 600, 219, 26.7, 2154.3]);
  assert.deepStrictEqual([a.sotu, a.tyel_er, a.unemp_er, a.accident, a.grouplife], [57.3, 513, 9.3, 15, 1.8]);
  const m = prev[1]; // 1250 €، عمره 68 — بعد سن TyEL وتأمين البطالة
  assert.strictEqual(m.gross, 1250); assert.strictEqual(m.tyel_emp, 0); assert.strictEqual(m.unemp_emp, 0); assert.strictEqual(m.sotu, 0);
  assert.strictEqual(m.tax, 125); assert.strictEqual(m.net, 1125);
  const y = prev[2]; // 15 سنة: بلا بطاقة ضريبة 60%، لا TyEL ولا بطالة
  assert.strictEqual(y.gross, 240); assert.strictEqual(y.tax, 144); assert.strictEqual(y.tyel_emp, 0); assert.strictEqual(y.unemp_emp, 0);
  ok('حساب القسيمة: الضريبة، TyEL، البطالة، sotu، الأعمار، بلا بطاقة ضريبة');

  // حد الدخل: بعد 40000 تُطبّق النسبة الإضافية
  const big = PR.calculate({ id: 9, name: 'B', tax_pct: 20, tax_pct_extra: 40, tax_limit: 40000, salary: 5000, pay_type: 'monthly', birth_date: '1980-01-01' }, { period: '2026-09', payDate: '2026-09-30' }, PR.DEFAULTS, 3800000);
  assert.strictEqual(big.tax, 1600); // 2000×20% + 3000×40%
  // المزايا العينية: تدخل في الضريبة ولا تُدفع نقداً
  const ben = PR.calculate({ id: 9, name: 'B', tax_pct: 20, salary: 2000, pay_type: 'monthly', birth_date: '1980-01-01' }, { period: '2026-09', payDate: '2026-09-30', benefit: 300 }, PR.DEFAULTS, 0);
  assert.strictEqual(ben.taxable, 2300); assert.strictEqual(ben.tax, 460);
  assert.strictEqual(ben.net, 1351.63); // 2000 − 460 − 167.90 − 20.47
  for (const p of [a, m, y, ben, big]) PR.voucherLines(p); // متوازن دائماً
  ok('حد الدخل السنوي والمزايا العينية والقيد المتوازن');

  // ===== 5) الترحيل =====
  const r = pay.run(cid, '2026-03', '2026-03-31', [{ employeeId: e1 }, { employeeId: e2, hours: 80, extra: 50 }]);
  assert.strictEqual(r.length, 2);
  assert.throws(() => pay.run(cid, '2026-03', '2026-03-31', [{ employeeId: e1 }]), /نفس الفترة/);
  const db = store.client(cid);
  const bal = (acc) => get(db, 'SELECT COALESCE(SUM(debit-credit),0) b FROM lines WHERE account=?', [acc]).b;
  assert.strictEqual(Math.round(bal('5000') * 100), 425000);
  assert.strictEqual(Math.round(bal('2905') * 100), -(215430 + 112500));
  assert.strictEqual(Math.round(bal('2910') * 100), -(60000 + 12500));
  const tot = get(db, 'SELECT SUM(debit) d, SUM(credit) k FROM lines');
  assert.strictEqual(Math.round(tot.d * 100), Math.round(tot.k * 100));
  const pl = ST.annual(store, cid, 2026);
  assert.ok(JSON.stringify(pl).includes('personnel'));
  // ytd: الشهر التالي يحسب من المتراكم
  const apr = pay.preview(cid, '2026-04', '2026-04-30', [{ employeeId: e1 }])[0];
  assert.strictEqual(apr.tax, 600);
  ok('ترحيل الرواتب: القيود، منع التكرار، أرصدة الالتزامات');

  // ===== 6) الملخص والإلغاء =====
  const sm = pay.summary(cid, '2026-03');
  assert.strictEqual(sm.count, 2);
  assert.strictEqual(sm.selfAssessed.tax, 725);
  assert.strictEqual(sm.selfAssessed.sotu, 57.3);
  assert.strictEqual(sm.selfAssessed.due, '2026-04-12');
  assert.strictEqual(sm.tulorekisteri[0].deadline, '2026-04-05');
  assert.ok(sm.tulorekisteri[0].items.some((i) => i[0] === '402'));
  const slip = pay.list(cid, 2026).find((p) => p.name === 'Aino Virtanen');
  assert.throws(() => ledger.reverse(cid, slip.voucher_id), /الرواتب/);
  pay.cancel(cid, slip.id);
  assert.strictEqual(pay.list(cid).find((p) => p.id === slip.id).status, 'cancelled');
  assert.throws(() => pay.cancel(cid, slip.id), /ملغاة/);
  assert.strictEqual(pay.summary(cid, '2026-03').count, 1);
  pay.run(cid, '2026-03', '2026-03-31', [{ employeeId: e1, bonus: 100 }]); // بعد الإلغاء يمكن إعادة الترحيل
  const html = PR.payslipHtml(pay.get(cid, pay.list(cid).find((p) => p.name === 'Aino Virtanen' && p.status === 'posted').id), store.getClient(cid));
  assert.ok(html.includes('PALKKALASKELMA') && html.includes('Bonus'));
  ok('ملخص Tulorekisteri والإقرار الذاتي، الإلغاء بقيد عكسي، إعادة الترحيل، القسيمة');

  // ===== 7) الإعدادات =====
  const st = pay.saveSettings(cid, { sotu: 2.0, accident: 0.8 });
  assert.strictEqual(st.sotu, 2); assert.strictEqual(st.tyel_employee, 7.3);
  assert.throws(() => pay.saveSettings(cid, { sotu: 150 }), /غير صحيحة/);
  ok('نسب الرواتب قابلة للتعديل لكل عميل');

  console.log('\nكل اختبارات 0.7 نجحت');
})().catch((e) => { console.error('✗', e); process.exit(1); });
