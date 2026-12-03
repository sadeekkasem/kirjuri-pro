// اختبارات 0.4: الأصول والإهلاك، القوائم السنوية وإقفال السنة، فواتير المبيعات
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { Store, all, get } = require('../src/core/store');
const { Folders } = require('../src/core/folders');
const { Ledger } = require('../src/core/ledger');
const { saveClient, ibanOk } = require('../src/core/clients');
const { Assets } = require('../src/core/assets');
const S = require('../src/core/statements');
const { Invoicing, viite, validViite, formatViite, virtualBarcode, invoiceHtml } = require('../src/core/invoicing');
const { emptyDoc, validate } = require('../src/core/ai');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kjr4-'));
const doc = (type, party, num, date, lines, paid = false) => {
  const net = lines.reduce((s, l) => s + l.net, 0), vat = lines.reduce((s, l) => s + l.vat, 0);
  return { ...emptyDoc(type), paid, party: { name: party, y_tunnus: '' }, invoice_number: num, invoice_date: date, lines, totals: { net, vat: Math.round(vat * 100) / 100, gross: Math.round((net + vat) * 100) / 100 } };
};

(async () => {
  const store = new Store(path.join(tmp, 'data'));
  await store.init();
  store.setup('salasana123');
  const folders = new Folders(path.join(tmp, 'Desktop'));
  folders.ensure();
  const ledger = new Ledger({ store, folders });
  const assets = new Assets({ store, ledger });
  ledger.afterApprove = (cid, did, d) => assets.fromDocument(cid, did, d);
  const post = (cid, d) => ledger.approve(cid, ledger.createManual(cid, d, null), d);

  const a = saveClient(store, folders, { name: 'Pizzeria Testi Oy', y_tunnus: '1234567-8', iban: 'FI21 1234 5600 0007 85', address: 'Torikatu 1\n05800 Hyvinkää', invoice_start: 1000 });
  assert.throws(() => saveClient(store, folders, { name: 'X', iban: 'FI00 1234' }), /IBAN/);
  assert.ok(ibanOk('FI2112345600000785') && !ibanOk('FI2112345600000786'));
  assert.ok(get(store.client(a), "SELECT number FROM accounts WHERE number='6800'"), 'حساب الإهلاك موجود');
  console.log('✓ بيانات العميل الجديدة والحسابات');

  // ===== 1) الأصول =====
  const oven = doc('purchase', 'Pizzaovet Oy', 'P-1', '2025-03-10', [{ description: 'Pizzauuni', account: '1100', net: 10000, vat_rate: 25.5, vat: 2550 }]);
  assert.ok(validate(oven).warnings.some((w) => w.includes('أصل ثابت')));
  assert.ok(validate(doc('purchase', 'X', '1', '2025-01-01', [{ description: 'puhelin', account: '1100', net: 500, vat_rate: 25.5, vat: 127.5 }])).warnings.some((w) => w.includes('مشترى صغير')));
  post(a, oven);
  let list = assets.list(a);
  assert.strictEqual(list.length, 1);
  assert.deepStrictEqual([list[0].name, list[0].category, list[0].cost, list[0].rate], ['Pizzauuni', 'machinery', 10000, 25]);
  const p25 = assets.preview(a, 2025);
  assert.strictEqual(p25.total, 2500, '25% من 10000');
  const r25 = assets.run(a, 2025);
  const dl = all(store.client(a), 'SELECT * FROM lines WHERE voucher_id=?', [r25.voucherId]);
  assert.deepStrictEqual(dl.map((l) => [l.account, l.debit, l.credit]), [['6800', 2500, 0], ['1100', 0, 2500]]);
  assert.throws(() => assets.run(a, 2025), /لا يوجد إهلاك/);
  assert.strictEqual(assets.preview(a, 2026).total, 1875, '25% من 7500');
  assert.throws(() => ledger.reverse(a, r25.voucherId), /إهلاك/);
  // أصل غير ملموس بقسط ثابت
  assets.add(a, { name: 'Kassajärjestelmä', category: 'intangible', acquired: '2025-06-01', cost: 5000, years: 5 });
  assert.strictEqual(assets.preview(a, 2025).items.find((i) => i.name === 'Kassajärjestelmä').amount, 1000);
  assert.strictEqual(assets.preview(a, 2025).items.length, 1, 'الآلة مُهلكة مسبقاً — يظهر الأصل الجديد فقط');
  assets.run(a, 2025);
  // الرصيد الصغير يُشطب كله
  const b = saveClient(store, folders, { name: 'Pieni Tmi' });
  assets.add(b, { name: 'Kahvinkeitin', category: 'machinery', acquired: '2025-02-01', cost: 1100 });
  const pb = assets.preview(b, 2025);
  assert.strictEqual(pb.total, 1100);
  assert.ok(pb.items[0].rule.includes('شطب كامل'));
  // إلغاء الإهلاك ثم إعادته
  assets.run(a, 2026);
  assets.undo(a, 2026);
  assert.strictEqual(get(store.client(a), "SELECT COUNT(*) n FROM asset_depr WHERE year='2026'").n, 0);
  const tb = ledger.trialBalance(a, '2026-01-01', '2026-12-31');
  assert.ok(tb.rows.filter((r) => r.number === '6800').every((r) => r.balance === 0));
  list = assets.list(a);
  assert.strictEqual(list.find((x) => x.name === 'Pizzauuni').bookValue, 7500);
  const rec = assets.reconcile(a, '2025-12-31');
  assert.ok(rec.find((r) => r.account === '1100').ok, 'حساب 1100 يطابق السجل');
  const r1000 = rec.find((r) => r.account === '1000');
  assert.deepStrictEqual([r1000.ok, r1000.books, r1000.register], [false, -1000, 4000], 'أصل يدوي بلا فاتورة شراء ← تحذير');
  console.log('✓ الأصول والإهلاك (25% من الرصيد المتبقي، الشطب ≤ 1200 €، القسط الثابت، الإلغاء، المطابقة)');

  // ===== 2) القوائم السنوية =====
  post(a, doc('sales', 'Asiakas Oy', '1', '2025-05-05', [{ description: 'Myynti', account: null, net: 20000, vat_rate: 14, vat: 2800 }]));
  post(a, doc('purchase', 'Kesko', 'K1', '2025-05-06', [{ description: 'Ainekset', account: '4000', net: 6000, vat_rate: 14, vat: 840 }]));
  post(a, doc('expense', 'Vuokranantaja', 'V1', '2025-05-07', [{ description: 'Vuokra', account: '7000', net: 3000, vat_rate: 0, vat: 0 }], true));
  post(a, doc('sales', 'Asiakas Oy', '2', '2026-02-02', [{ description: 'Myynti', account: null, net: 5000, vat_rate: 13.5, vat: 675 }]));
  const y25 = S.annual(store, a, 2025);
  const R = (rows, key) => rows.find((r) => r.key === key).v;
  assert.strictEqual(R(y25.income, 'revenue'), 20000);
  assert.strictEqual(R(y25.income, 'materials'), -6000);
  assert.strictEqual(R(y25.income, 'depreciation'), -3500, '2500 آلات + 1000 برنامج');
  assert.strictEqual(R(y25.income, 'otherExp'), -3000);
  assert.strictEqual(R(y25.income, 'result'), 7500);
  assert.strictEqual(R(y25.income, 'result'), ledger.profitLoss(a, '2025-01-01', '2025-12-31').result, 'يطابق تقرير الأرباح والخسائر');
  assert.ok(y25.balanced, 'ميزانية 2025 متوازنة');
  const y26 = S.annual(store, a, 2026);
  assert.ok(y26.balanced && y26.hasPrev);
  const retained = y26.liabilities.find((r) => r.fi.startsWith('Edellisten'));
  assert.deepStrictEqual([retained.v, retained.prev], [7500, 0], 'ربح 2025 يظهر كأرباح سنوات سابقة في 2026');
  assert.strictEqual(y26.liabilities.find((r) => r.fi.startsWith('Tilikauden')).v, 5000, 'إهلاك 2026 أُلغي أعلاه');
  assert.strictEqual(y26.income[0].prev, 20000, 'عمود السنة السابقة');
  const bs26 = ledger.balanceSheet(a, '2026-12-31');
  assert.ok(bs26.balanced && bs26.priorResult === 7500);
  // إقفال السنة
  S.closeYear(store, a, 2025);
  assert.throws(() => S.closeYear(store, a, 2025), /مقفلة مسبقاً/);
  assert.strictEqual(get(store.client(a), "SELECT COUNT(*) n FROM locked_periods WHERE period LIKE '2025-%'").n, 12);
  assert.throws(() => post(a, doc('purchase', 'Late', 'L1', '2025-12-20', [{ description: 'x', account: '7990', net: 10, vat_rate: 0, vat: 0 }])), /مقفلة/);
  assert.strictEqual(S.closedYears(store, a)[0].result, 7500);
  const html = S.tilinpaatosHtml(store.getClient(a), y25, { staff: 2, place: 'Hyvinkää' });
  for (const t of ['TILINPÄÄTÖS', 'Pizzeria Testi Oy', 'Tuloslaskelma', 'Vastattavaa', '7 500,00', '1753/2015', 'Tase-erittelyt', 'keskimäärin 2']) assert.ok(html.replace(/ /g, ' ').includes(t), 'HTML يحتوي ' + t);
  console.log('✓ القوائم السنوية بالقالب الفنلندي، عمود المقارنة، إقفال السنة');

  // ===== 3) فواتير المبيعات =====
  assert.strictEqual(viite(123), '1232', 'مثال مرجعي معروف');
  assert.ok(validViite('1232') && !validViite('1233'));
  assert.strictEqual(viite(1000), '10003');
  assert.strictEqual(formatViite('868516259619897'), '86851 62596 19897');
  // مثال اتحاد البنوك الفنلندية للشيفرة الافتراضية الإصدار 4
  assert.strictEqual(virtualBarcode({ iban: 'FI79 4405 2020 0360 82', amount: 4883.15, reference: '86851 62596 19897', due: '2010-06-12' }), '479440520200360820048831500000000868516259619897100612');
  const inv = new Invoicing({ store, ledger });
  assert.strictEqual(inv.nextNumber(a), 1000);
  const form = { date: '2026-03-01', paymentDays: 14, customer: { name: 'Ravintola Asiakas Oy', y_tunnus: '7654321-0', address: 'Katu 2', email: 'laskut@asiakas.fi' },
    items: [{ description: 'Pizza catering', qty: 3, price: 100, vat_rate: 13.5 }, { description: 'Juomat', qty: 10, price: 4.5, vat_rate: 25.5 }, { description: '', qty: 0, price: 0, vat_rate: 0 }] };
  const built = inv.build(a, form);
  assert.deepStrictEqual(built.doc.totals, { net: 345, vat: 51.98, gross: 396.98 });
  assert.strictEqual(built.doc.due_date, '2026-03-15');
  assert.strictEqual(built.doc.reference, '10003');
  const pdf = path.join(tmp, 'lasku.pdf');
  fs.writeFileSync(pdf, '%PDF invoice');
  const out = inv.issue(a, form, pdf);
  assert.strictEqual(out.number, '1000');
  const il = all(store.client(a), 'SELECT * FROM lines WHERE voucher_id=?', [out.voucherId]);
  assert.strictEqual(il.find((l) => l.account === '1700').debit, 396.98);
  assert.strictEqual(il.find((l) => l.account === '3010').credit, 300);
  assert.strictEqual(il.find((l) => l.account === '3000').credit, 45);
  assert.ok(out.file.includes(path.join('03_تمت_المراجعة', 'Pizzeria_Testi_Oy', '2026', '03', 'المبيعات')) && fs.existsSync(out.file));
  assert.strictEqual(inv.nextNumber(a), 1001);
  assert.throws(() => inv.issue(a, { ...form, number: 1000 }), /مستخدم مسبقاً/);
  assert.throws(() => inv.build(a, { customer: { name: 'X' }, items: [] }), /سطراً/);
  assert.strictEqual(inv.customers(a)[0].email, 'laskut@asiakas.fi');
  assert.strictEqual(inv.issued(a)[0].doc.invoice_number, '1000');
  const ih = invoiceHtml(built);
  assert.ok(ih.includes('LASKU') && ih.includes('Virtuaaliviivakoodi: 4') && ih.includes('10003') && ih.includes('396,98'));
  console.log('✓ فواتير المبيعات: الرقم، viite، الشيفرة الافتراضية، الترحيل، المشترون');

  // بنية البيانات القديمة تُرقّى (الحسابات الجديدة تُضاف دون مسح)
  store.lock();
  const s2 = new Store(path.join(tmp, 'data'));
  await s2.init();
  assert.ok(s2.unlock('salasana123'));
  assert.strictEqual(s2.getClient(a).iban, 'FI2112345600000785');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('\nكل اختبارات 0.4 نجحت');
})().catch((e) => { console.error('✗', e); process.exit(1); });
