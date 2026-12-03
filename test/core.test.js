// اختبار المحرك كاملاً بدون Electron وبقراءة ذكاء اصطناعي وهمية
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { Store, all, get } = require('../src/core/store');
const { Folders } = require('../src/core/folders');
const { Intake } = require('../src/core/intake');
const { Ledger } = require('../src/core/ledger');
const { saveClient } = require('../src/core/clients');
const { validate, parseJson, emptyDoc } = require('../src/core/ai');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kjr-'));
const desktop = path.join(tmp, 'Desktop');
let fakeResponses = [];

function raw(o) {
  return {
    doc_kind: 'invoice', seller: { name: 'Kesko Oyj', y_tunnus: '0109862-8' }, buyer: { name: 'Ravintola Alsham Oy', y_tunnus: '3123456-7' },
    invoice_number: 'K-1001', invoice_date: '2026-11-14', due_date: '2026-11-28', currency: 'EUR', iban: 'FI2112345600000785', reference: '1232', paid: false,
    lines: [{ description: 'Elintarvikkeet', net: 100, vat_rate: 13.5, vat: 13.5 }, { description: 'Pesuaineet', net: 20, vat_rate: 25.5, vat: 5.1 }],
    totals: { net: 120, vat: 18.6, gross: 138.6 }, client_id: null, client_role: null, suggested_account: '4000',
    confidence: { seller: 0.98, totals: 0.95 }, notes: null, ...o,
  };
}

(async () => {
  const store = new Store(path.join(tmp, 'data'));
  await store.init();
  store.setup('salasana123');
  const folders = new Folders(desktop);
  folders.ensure();
  const changes = [];
  const intake = new Intake({
    store, folders, onChange: (id) => changes.push(id), log: { error: (...a) => { throw a[2]; } },
    getAi: () => ({ apiKey: 'test-key', model: 'x' }),
    extract: async () => ({ raw: fakeResponses.shift() }),
  });
  const ledger = new Ledger({ store, folders });

  // 1) عملاء منفصلون
  const a = saveClient(store, folders, { name: 'Ravintola Alsham Oy', y_tunnus: '3123456-7' });
  const b = saveClient(store, folders, { name: 'Kauppa Alnoor Tmi', y_tunnus: '3234567-8', vat_period: 'quarter' });
  assert.throws(() => saveClient(store, folders, { name: 'X', y_tunnus: '123' }), /Y-tunnus/);
  assert.ok(fs.existsSync(store.clientPath(a)) && fs.existsSync(store.clientPath(b)));
  assert.ok(fs.existsSync(folders.p('01_الوارد', 'Ravintola_Alsham_Oy')));
  console.log('✓ عملاء منفصلون + مجلدات');

  // 2) ملف في مجلد العميل ← بانتظار المراجعة
  const inA = folders.p('01_الوارد', 'Ravintola_Alsham_Oy', 'lasku.pdf');
  fs.writeFileSync(inA, '%PDF-1.4 fake invoice 1');
  fakeResponses.push(raw());
  const r1 = await intake.process(inA);
  assert.strictEqual(r1.status, 'review');
  assert.ok(!fs.existsSync(inA) && fs.existsSync(r1.path) && r1.path.includes('02_بانتظار_المراجعة'));
  const doc1 = JSON.parse(get(store.client(a), 'SELECT extracted_json FROM documents WHERE id=?', [r1.id]).extracted_json);
  assert.strictEqual(doc1.doc_type, 'purchase');
  assert.strictEqual(doc1.party.name, 'Kesko Oyj');
  assert.strictEqual(doc1.lines[0].account, '4000');
  assert.ok(validate(doc1, store.vatRatesFor(doc1.invoice_date)).ok);
  console.log('✓ الاستقبال والقراءة والتطبيع');

  // 3) نفس الملف مرة أخرى ← رفض تلقائي كمكرر
  fs.writeFileSync(inA, '%PDF-1.4 fake invoice 1');
  const r2 = await intake.process(inA);
  assert.strictEqual(r2.status, 'duplicate');
  assert.ok(r2.path.includes('04_المرفوض') && fs.existsSync(r2.path + '.سبب_الرفض.txt'));
  console.log('✓ كشف الملف المكرر');

  // 4) ملف في _عام يُعرف عميله من Y-tunnus (فاتورة مبيعات للعميل ب)
  const inG = folders.p('01_الوارد', '_عام', 'myynti.jpg');
  fs.writeFileSync(inG, 'fake jpg sales');
  fakeResponses.push(raw({ seller: { name: 'Kauppa Alnoor Tmi', y_tunnus: '3234567-8' }, buyer: { name: 'Asiakas Oy', y_tunnus: '1111111-1' }, invoice_number: '55',
    lines: [{ description: 'Myynti', net: 200, vat_rate: 25.5, vat: 51 }], totals: { net: 200, vat: 51, gross: 251 } }));
  const r3 = await intake.process(inG);
  assert.strictEqual(r3.status, 'review');
  const doc3 = JSON.parse(get(store.client(b), 'SELECT extracted_json FROM documents WHERE id=?', [r3.id]).extracted_json);
  assert.strictEqual(doc3.doc_type, 'sales');
  assert.strictEqual(doc3.party.name, 'Asiakas Oy');
  assert.strictEqual(get(store.client(a), "SELECT COUNT(*) n FROM documents WHERE status='review'").n, 1, 'العميل أ لا يرى مستندات ب');
  console.log('✓ تحديد العميل من _عام + فصل العملاء');

  // 5) ملف لا يُعرف عميله ← غير محدد ← إسناد يدوي
  const inU = folders.p('01_الوارد', 'unknown.png');
  fs.writeFileSync(inU, 'fake png unknown');
  fakeResponses.push(raw({ buyer: { name: 'Tuntematon', y_tunnus: null }, invoice_number: 'U-1' }));
  const r4 = await intake.process(inU);
  assert.strictEqual(r4.status, 'unassigned');
  const u = get(store.master, "SELECT * FROM unassigned WHERE status='open'");
  const r5 = intake.assign(u.id, a, 'buyer');
  assert.strictEqual(r5.status, 'review');
  console.log('✓ غير محدد ← إسناد يدوي');

  // 6) الموافقة والترحيل
  const vid = ledger.approve(a, r1.id, doc1);
  const lines = all(store.client(a), 'SELECT * FROM lines WHERE voucher_id=?', [vid]);
  const sumD = lines.reduce((s, l) => s + l.debit, 0), sumC = lines.reduce((s, l) => s + l.credit, 0);
  assert.strictEqual(Math.round(sumD * 100), Math.round(sumC * 100));
  assert.strictEqual(lines.find((l) => l.account === '2871').credit, 138.6);
  assert.strictEqual(lines.filter((l) => l.account === '1763').reduce((s, l) => s + l.debit, 0), 18.6);
  const moved = get(store.client(a), 'SELECT file_path FROM documents WHERE id=?', [r1.id]).file_path;
  assert.ok(moved.includes(path.join('03_تمت_المراجعة', 'Ravintola_Alsham_Oy', '2026', '11', 'المشتريات')) && fs.existsSync(moved));
  assert.ok(get(store.client(a), "SELECT * FROM vendor_rules WHERE party_key='Y:0109862-8'"));
  console.log('✓ الترحيل بقيد متوازن + نقل الملف + تعلّم المورد');

  // 7) مبيعات العميل ب + ملخص ALV
  ledger.approve(b, r3.id, doc3);
  const vat = ledger.vatSummary(b, '2026-11-01', '2026-11-30');
  assert.strictEqual(vat.outputTax, 51);
  assert.strictEqual(vat.sales[0].base, 200);
  const vatA = ledger.vatSummary(a, '2026-11-01', '2026-11-30');
  assert.strictEqual(vatA.deductibleTax, 18.6);
  assert.strictEqual(vatA.payable, -18.6);
  console.log('✓ ملخص ALV');

  // 8) التقارير
  const tb = ledger.trialBalance(a, '2026-01-01', '2026-12-31');
  assert.ok(tb.balanced);
  const pl = ledger.profitLoss(b, '2026-01-01', '2026-12-31');
  assert.strictEqual(pl.totalRevenue, 200);
  const bs = ledger.balanceSheet(b, '2026-12-31');
  assert.ok(bs.balanced, 'الميزانية متوازنة');
  console.log('✓ ميزان المراجعة، الأرباح والخسائر، الميزانية');

  // 9) قفل الفترة يمنع الترحيل
  const r5doc = JSON.parse(get(store.client(a), 'SELECT extracted_json FROM documents WHERE id=?', [r5.id]).extracted_json);
  ledger.lockPeriod(a, '2026-11');
  assert.throws(() => ledger.approve(a, r5.id, r5doc), /مقفلة/);
  assert.throws(() => ledger.reverse(a, vid, '2026-11-20'), /مقفلة/);
  ledger.unlockPeriod(a, '2026-11');
  console.log('✓ قفل الفترة');

  // 10) القيد العكسي يعيد المستند للمراجعة
  ledger.reverse(a, vid, '2026-11-30');
  assert.strictEqual(get(store.client(a), 'SELECT status FROM documents WHERE id=?', [r1.id]).status, 'review');
  assert.ok(ledger.trialBalance(a, '2026-01-01', '2026-12-31').rows.every((r) => r.balance === 0));
  assert.throws(() => ledger.reverse(a, vid), /معكوس/);
  console.log('✓ القيد العكسي');

  // 11) الرفض مع السبب
  ledger.reject(a, r5.id, 'الفاتورة غير واضحة');
  const rj = get(store.client(a), 'SELECT * FROM documents WHERE id=?', [r5.id]);
  assert.strictEqual(rj.status, 'rejected');
  assert.ok(rj.file_path.includes('04_المرفوض') && fs.existsSync(rj.file_path + '.سبب_الرفض.txt'));
  console.log('✓ الرفض');

  // 12) إشعار دائن (مبالغ سالبة) وحساب ضيافة غير قابل للخصم
  const credit = { ...emptyDoc('purchase'), party: { name: 'Kesko Oyj', y_tunnus: '0109862-8' }, invoice_number: 'HY-1', invoice_date: '2026-11-15',
    lines: [{ description: 'Hyvitys', account: '4000', net: -10, vat_rate: 13.5, vat: -1.35 }], totals: { net: -10, vat: -1.35, gross: -11.35 } };
  const mid = ledger.createManual(a, credit, null);
  const cv = ledger.approve(a, mid, credit);
  const cl = all(store.client(a), 'SELECT * FROM lines WHERE voucher_id=?', [cv]);
  assert.strictEqual(cl.find((l) => l.account === '2871').debit, 11.35);
  const rep = { ...emptyDoc('expense'), party: { name: 'Ravintola X' }, invoice_number: 'R1', invoice_date: '2026-11-16', paid: true,
    lines: [{ description: 'Lounas', account: '7950', net: 50, vat_rate: 13.5, vat: 6.75 }], totals: { net: 50, vat: 6.75, gross: 56.75 } };
  const rid = ledger.approve(a, ledger.createManual(a, rep, null), rep);
  const rl = all(store.client(a), 'SELECT * FROM lines WHERE voucher_id=?', [rid]);
  assert.strictEqual(rl.find((l) => l.account === '7950').debit, 56.75);
  assert.ok(!rl.find((l) => l.account === '1763'));
  assert.strictEqual(rl.find((l) => l.account === '1910').credit, 56.75);
  console.log('✓ إشعار دائن + ضيافة غير قابلة للخصم + مدفوع نقداً');

  // 13) التحقق والنسب حسب التاريخ
  const bad = { ...doc1, lines: [{ ...doc1.lines[0], vat_rate: 14 }], totals: { net: 100, vat: 13.5, gross: 113.5 } };
  assert.ok(validate(bad, store.vatRatesFor('2026-11-14')).warnings.some((w) => w.includes('غير سارية')));
  assert.ok(store.vatRatesFor('2025-06-01').some((r) => r.rate === 14));
  assert.ok(!validate({ ...doc1, totals: { net: 1, vat: 1, gross: 5 } }).ok);
  assert.deepStrictEqual(parseJson('```json\n{"a":1}\n```'), { a: 1 });
  console.log('✓ التحقق ونسب ALV حسب التاريخ');

  // 14) التشفير: القفل وإعادة الفتح، وكلمة مرور خاطئة
  store.lock();
  assert.ok(!fs.readFileSync(store.clientPath(a)).includes(Buffer.from('Kesko')));
  const s2 = new Store(path.join(tmp, 'data'));
  await s2.init();
  assert.strictEqual(s2.unlock('wrong-pass'), false);
  assert.strictEqual(s2.unlock('salasana123'), true);
  assert.strictEqual(s2.listClients().length, 2);
  assert.ok(get(s2.client(a), 'SELECT COUNT(*) n FROM vouchers').n >= 4);
  assert.ok(s2.backupTo(path.join(tmp, 'bk')));
  console.log('✓ التشفير والقفل والنسخ الاحتياطي');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('\nكل الاختبارات نجحت');
})().catch((e) => { console.error('✗', e); process.exit(1); });
