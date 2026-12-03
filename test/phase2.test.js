// اختبارات المرحلة 2: Finvoice، الإيميل، البنك، النواقص، المطالبة، المواعيد
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const MailComposer = require('nodemailer/lib/mail-composer');
const { Store, all, get } = require('../src/core/store');
const { Folders } = require('../src/core/folders');
const { Intake } = require('../src/core/intake');
const { Ledger } = require('../src/core/ledger');
const { Bank, parseCsv, parseCamt, parseAmount } = require('../src/core/bank');
const { MailIntake, Mailer, clientForSender } = require('../src/core/email');
const { saveClient } = require('../src/core/clients');
const { parseFinvoice } = require('../src/core/finvoice');
const F = require('../src/core/followup');
const { emptyDoc } = require('../src/core/ai');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kjr2-'));

const FINVOICE = `<?xml version="1.0" encoding="UTF-8"?>
<Finvoice Version="3.0">
 <SellerPartyDetails><SellerPartyIdentifier>0109862-8</SellerPartyIdentifier><SellerOrganisationName>Kesko Oyj</SellerOrganisationName><SellerOrganisationTaxCode>FI01098628</SellerOrganisationTaxCode></SellerPartyDetails>
 <BuyerPartyDetails><BuyerPartyIdentifier>3123456-7</BuyerPartyIdentifier><BuyerOrganisationName>Ravintola Alsham Oy</BuyerOrganisationName></BuyerPartyDetails>
 <InvoiceDetails>
  <InvoiceTypeCode>INV01</InvoiceTypeCode>
  <InvoiceTotalVatExcludedAmount AmountCurrencyIdentifier="EUR">300,00</InvoiceTotalVatExcludedAmount>
  <InvoiceTotalVatAmount AmountCurrencyIdentifier="EUR">53,10</InvoiceTotalVatAmount>
  <InvoiceTotalVatIncludedAmount AmountCurrencyIdentifier="EUR">353,10</InvoiceTotalVatIncludedAmount>
  <InvoiceNumber>K-2002</InvoiceNumber><InvoiceDate Format="CCYYMMDD">20261105</InvoiceDate>
  <VatSpecificationDetails><VatBaseAmount AmountCurrencyIdentifier="EUR">200,00</VatBaseAmount><VatRatePercent>13,5</VatRatePercent><VatRateAmount AmountCurrencyIdentifier="EUR">27,00</VatRateAmount></VatSpecificationDetails>
  <VatSpecificationDetails><VatBaseAmount AmountCurrencyIdentifier="EUR">100,00</VatBaseAmount><VatRatePercent>25,5</VatRatePercent><VatRateAmount AmountCurrencyIdentifier="EUR">25,50</VatRateAmount></VatSpecificationDetails>
  <PaymentTermsDetails><InvoiceDueDate Format="CCYYMMDD">20261119</InvoiceDueDate></PaymentTermsDetails>
 </InvoiceDetails>
 <EpiDetails><EpiPartyDetails><EpiBeneficiaryPartyDetails><EpiAccountID IdentificationSchemeName="IBAN">FI21 1234 5600 0007 85</EpiAccountID></EpiBeneficiaryPartyDetails></EpiPartyDetails>
  <EpiPaymentInstructionDetails><EpiRemittanceInfoIdentifier IdentificationSchemeName="SPY">12344</EpiRemittanceInfoIdentifier></EpiPaymentInstructionDetails></EpiDetails>
</Finvoice>`;

const rawEmail = (from, subject, attachments) => new Promise((res, rej) => new MailComposer({ from, to: 'laskut@toimisto.fi', subject, text: 'liitteenä', attachments, messageId: `<${subject}@test>` }).compile().build((e, m) => (e ? rej(e) : res(m))));

(async () => {
  const store = new Store(path.join(tmp, 'data'));
  await store.init();
  store.setup('salasana123');
  const folders = new Folders(path.join(tmp, 'Desktop'));
  folders.ensure();
  const intake = new Intake({ store, folders, getAi: () => ({ apiKey: '' }), extract: async () => { throw new Error('no ai'); }, log: { error: (...a) => { throw a[2]; } } });
  const ledger = new Ledger({ store, folders });
  const bank = new Bank({ store });
  const a = saveClient(store, folders, { name: 'Ravintola Alsham Oy', y_tunnus: '3123456-7', emails: 'omistaja@alsham.fi, @alsham.fi', language: 'ar', contact_name: 'أبو محمد' });
  const b = saveClient(store, folders, { name: 'Kauppa Alnoor Tmi', y_tunnus: '3234567-8', emails: 'alnoor@gmail.com', vat_period: 'quarter' });
  assert.throws(() => saveClient(store, folders, { name: 'X', emails: 'not-an-email' }), /إيميل/);

  // 1) Finvoice مباشرة بلا ذكاء اصطناعي
  const fv = parseFinvoice(FINVOICE);
  assert.strictEqual(fv.totals.gross, 353.1);
  assert.strictEqual(fv.lines.length, 2);
  assert.strictEqual(fv.lines[0].vat_rate, 13.5);
  assert.strictEqual(fv.invoice_date, '2026-11-05');
  assert.strictEqual(fv.iban, 'FI2112345600000785');
  fs.writeFileSync(folders.p('01_الوارد', '_عام', 'kesko.xml'), FINVOICE);
  const r1 = await intake.process(folders.p('01_الوارد', '_عام', 'kesko.xml'));
  assert.strictEqual(r1.status, 'review', 'Finvoice يُعرف عميله من Y-tunnus');
  const d1 = JSON.parse(get(store.client(a), 'SELECT extracted_json FROM documents WHERE id=?', [r1.id]).extracted_json);
  assert.strictEqual(d1.party.name, 'Kesko Oyj');
  assert.strictEqual(d1.doc_type, 'purchase');
  fs.writeFileSync(folders.p('01_الوارد', '_عام', 'other.xml'), '<root/>');
  assert.strictEqual((await intake.process(folders.p('01_الوارد', '_عام', 'other.xml'))).status, 'unsupported');
  console.log('✓ Finvoice');

  // 2) الإيميل: المرسل ← العميل، والمرفق ← مجلد الوارد
  const clients = store.listClients();
  assert.strictEqual(clientForSender('OMISTAJA@alsham.fi', clients).id, a);
  assert.strictEqual(clientForSender('kirjanpito@alsham.fi', clients).id, a, 'نطاق @alsham.fi');
  assert.strictEqual(clientForSender('x@unknown.fi', clients), null);
  const pdf = fs.readFileSync(path.join(__dirname, 'sample-invoice.pdf'));
  const mails = [
    await rawEmail('Omistaja <omistaja@alsham.fi>', 'Laskut marraskuu', [{ filename: 'lasku 1.pdf', content: pdf }, { filename: 'notes.docx', content: 'x' }]),
    await rawEmail('tuntematon@firma.fi', 'Lasku', [{ filename: 'kuitti.jpg', content: Buffer.from('jpgdata') }]),
    await rawEmail('omistaja@alsham.fi', 'Ei liitteitä', []),
  ];
  const seen = [];
  const senders = ['omistaja@alsham.fi', 'tuntematon@firma.fi', 'omistaja@alsham.fi'];
  const fakeImap = {
    connect: async () => {}, logout: async () => {},
    getMailboxLock: async () => ({ release() {} }),
    search: async () => [1, 2, 3].filter((u) => !seen.includes(u)),
    fetchOne: async (uid, q) => (q.envelope ? { envelope: { from: [{ address: senders[uid - 1] }] } } : { source: mails[uid - 1] }),
    messageFlagsAdd: async (uid) => seen.push(uid),
  };
  store.setSetting('email_config', JSON.stringify({ imap_host: 'imap.test', user: 'laskut@toimisto.fi', from_name: 'Tilitoimisto Sadeek' }));
  const mail = new MailIntake({ store, folders, getConfig: () => JSON.parse(store.getSetting('email_config')), getPassword: () => 'pw', clientFactory: () => fakeImap });
  const res = await mail.poll();
  assert.deepStrictEqual(res, { messages: 2, files: 1, unknown: 0, skipped: 1 });
  assert.deepStrictEqual(seen, [1, 3], 'رسالة المرسل غير المعروف تبقى غير مقروءة');
  const aFiles = fs.readdirSync(folders.p('01_الوارد', 'Ravintola_Alsham_Oy'));
  assert.ok(aFiles.length === 1 && aFiles[0].endsWith('.pdf'), 'docx تُتجاهل');
  assert.strictEqual(fs.readdirSync(folders.p('01_الوارد', '_عام')).length, 0);
  // صندوق مخصص للفواتير: نقبل غير المعروفين ← _عام
  store.setSetting('email_config', JSON.stringify({ ...JSON.parse(store.getSetting('email_config')), accept_unknown: true }));
  assert.deepStrictEqual(await mail.poll(), { messages: 1, files: 1, unknown: 1, skipped: 0 });
  assert.strictEqual(fs.readdirSync(folders.p('01_الوارد', '_عام')).length, 1);
  assert.strictEqual((await mail.poll()).files, 0, 'نفس الرسائل لا تُحفظ مرتين');
  const { cleanSecret, friendlyError } = require('../src/core/email');
  assert.strictEqual(cleanSecret(' abcd efgh\u00a0ijkl\u200bmnop '), 'abcdefghijklmnop');
  assert.throws(() => cleanSecret('شيسبلاتنمكطئءؤرلا'), /إنجليزية/);
  assert.ok(/رفض اسم المستخدم/.test(friendlyError(new Error('Invalid login: 535-5.7.8 Username and Password not accepted'))));
  console.log('✓ استلام الإيميل وتوجيه المرفقات');

  // 3) الإرسال عبر SMTP (نقل وهمي)
  const sent = [];
  const mailer = new Mailer({ getConfig: () => ({ smtp_host: 'smtp.test', user: 'laskut@toimisto.fi', from_name: 'Tilitoimisto' }), getPassword: () => 'pw',
    transportFactory: () => require('nodemailer').createTransport({ jsonTransport: true }) });
  const info = await mailer.send({ to: 'omistaja@alsham.fi', subject: 'Testi', text: 'hei' });
  const msg = JSON.parse(info.message);
  assert.strictEqual(msg.from.address, 'laskut@toimisto.fi');
  console.log('✓ إرسال الإيميل');

  // 4) كشف البنك: CSV بنكي فنلندي + camt.053
  assert.strictEqual(parseAmount('-1 234,56'), -1234.56);
  assert.strictEqual(parseAmount('1.234,50'), 1234.5);
  assert.strictEqual(parseAmount('+353,10'), 353.1);
  const csv = '﻿Tilinumero: FI00 1234;;;;;\nKirjauspäivä;Arvopäivä;Määrä EUROA;Saaja/Maksaja;Viite;Viesti;Arkistointitunnus\n'
    + '19.11.2026;19.11.2026;-353,10;KESKO OYJ;12344;;A1\n'
    + '20.11.2026;20.11.2026;-12,50;OP;;Palvelumaksu;A2\n'
    + '21.11.2026;21.11.2026;-89,00;TELIA FINLAND OYJ;;Lasku 556;A3\n'
    + '22.11.2026;22.11.2026;500,00;ASIAKAS OY;;;A4\n';
  const rows = parseCsv(csv);
  assert.strictEqual(rows.length, 4);
  assert.deepStrictEqual([rows[0].date, rows[0].amount, rows[0].reference], ['2026-11-19', -353.1, '12344']);
  const camt = `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt>
    <Ntry><Amt Ccy="EUR">251.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-11-25</Dt></BookgDt><AcctSvcrRef>C1</AcctSvcrRef>
     <NtryDtls><TxDtls><RltdPties><Dbtr><Nm>Asiakas Oy</Nm></Dbtr></RltdPties><RmtInf><Ustrd>Lasku 55</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
    <Ntry><Amt Ccy="EUR">40.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-11-26</Dt></BookgDt><AcctSvcrRef>C2</AcctSvcrRef></Ntry>
  </Stmt></BkToCstmrStmt></Document>`;
  const cm = parseCamt(camt);
  assert.deepStrictEqual(cm.map((t) => t.amount), [251, -40]);
  assert.strictEqual(cm[0].counterparty, 'Asiakas Oy');
  console.log('✓ قراءة CSV و camt.053');

  // 5) المطابقة: فاتورة Finvoice المعتمدة ↔ دفعة البنك بنفس المبلغ والمرجع
  ledger.approve(a, r1.id, d1);
  const imp = bank.import(a, csv, 'op.csv');
  assert.deepStrictEqual(imp, { added: 4, skipped: 0, total: 4 });
  assert.strictEqual(bank.import(a, csv, 'op.csv').added, 0, 'لا تكرار عند إعادة الاستيراد');
  const sug = bank.suggest(a);
  assert.strictEqual(sug.length, 1);
  assert.ok(sug[0].sure && sug[0].why.includes('الرقم المرجعي مطابق'));
  const pv = bank.confirm(a, sug[0].txId, sug[0].docId);
  const pl = all(store.client(a), 'SELECT * FROM lines WHERE voucher_id=?', [pv]);
  assert.strictEqual(pl.find((l) => l.account === '2871').debit, 353.1);
  assert.strictEqual(pl.find((l) => l.account === '1910').credit, 353.1);
  assert.strictEqual(bank.suggest(a).length, 0);
  assert.throws(() => ledger.reverse(a, get(store.client(a), 'SELECT voucher_id v FROM documents WHERE id=?', [r1.id]).v), /دفعة/);
  // مصاريف بنكية بلا فاتورة ← ترحيل مباشر، وتجاهل حركة
  const fee = get(store.client(a), "SELECT id FROM bank_transactions WHERE counterparty='OP'").id;
  bank.postDirect(a, fee, '7650', 'رسوم الخدمة');
  const inc = get(store.client(a), "SELECT id FROM bank_transactions WHERE amount=500").id;
  assert.throws(() => bank.ignore(a, inc, ''), /سبب/);
  bank.ignore(a, inc, 'تحويل بين حسابات المالك');
  assert.ok(ledger.trialBalance(a, '2026-01-01', '2026-12-31').balanced);
  console.log('✓ مطابقة البنك والترحيل المباشر والتجاهل');

  // 6) فاتورة مدفوعة نقداً ← ربط فقط بلا قيد جديد
  const cash = { ...emptyDoc('expense'), paid: true, party: { name: 'Telia Finland Oyj' }, invoice_number: '556', invoice_date: '2026-11-20',
    lines: [{ description: 'Puhelin', account: '7500', net: 70.92, vat_rate: 25.5, vat: 18.08 }], totals: { net: 70.92, vat: 18.08, gross: 89 } };
  const cid = ledger.createManual(a, cash, null);
  ledger.approve(a, cid, cash);
  const vBefore = get(store.client(a), 'SELECT COUNT(*) n FROM vouchers').n;
  const s2 = bank.suggest(a);
  assert.strictEqual(s2.length, 1);
  bank.confirm(a, s2[0].txId, s2[0].docId);
  assert.strictEqual(get(store.client(a), 'SELECT COUNT(*) n FROM vouchers').n, vBefore, 'لا قيد مكرر');
  console.log('✓ ربط الفواتير المدفوعة نقداً');

  // 7) الأوراق الناقصة: مورّد متكرر غائب + فجوة أرقام مبيعات + حركة بنكية بلا مستند
  const mk = (cl, type, party, num, date, gross) => {
    const d = { ...emptyDoc(type), party: { name: party, y_tunnus: party === 'Vuokranantaja Oy' ? '1111111-1' : '' }, invoice_number: num, invoice_date: date,
      lines: [{ description: 'x', account: type === 'sales' ? null : '7000', net: gross, vat_rate: 0, vat: 0 }], totals: { net: gross, vat: 0, gross } };
    ledger.approve(cl, ledger.createManual(cl, d, null), d);
  };
  mk(b, 'purchase', 'Vuokranantaja Oy', 'V-8', '2026-08-01', 900);
  mk(b, 'purchase', 'Vuokranantaja Oy', 'V-9', '2026-09-01', 900);
  mk(b, 'purchase', 'Vuokranantaja Oy', 'V-10', '2026-10-01', 900);
  for (const n of [101, 102, 104, 106]) mk(b, 'sales', 'Asiakas', String(n), '2026-11-1' + (n % 10), 100);
  bank.import(b, camt, 'nordea.xml');
  const today = new Date('2026-12-08T10:00:00Z');
  const miss = F.missingDocs(store, b, today);
  assert.strictEqual(miss.target, '2026-11');
  assert.strictEqual(miss.overdue, true, 'بعد يوم 5');
  const kinds = miss.items.map((i) => i.kind);
  assert.ok(kinds.includes('recurring') && miss.items.find((i) => i.kind === 'recurring').vendor === 'Vuokranantaja Oy');
  assert.deepStrictEqual(miss.items.find((i) => i.kind === 'gap').numbers, [103, 105]);
  assert.ok(kinds.includes('bank_out') && kinds.includes('bank_in'));
  assert.ok(!kinds.includes('none'));
  assert.ok(F.missingDocs(store, a, new Date('2026-12-03T10:00:00Z')).overdue === false, 'قبل الموعد');
  console.log('✓ كشف الأوراق الناقصة');

  // 8) رسالة المطالبة بلغة العميل ونبرة تتصاعد، والإرسال التلقائي
  const m1 = F.draftChase(store, b, miss, 1);
  assert.ok(m1.subject.startsWith('puuttuvat') && m1.body.includes('Vuokranantaja Oy') && m1.to === 'alnoor@gmail.com');
  assert.ok(F.draftChase(store, b, miss, 3).subject.startsWith('Kiireellinen'));
  const ma = F.draftChase(store, a, F.missingDocs(store, a, today), 2);
  assert.ok(ma.subject.startsWith('تذكير') && ma.body.includes('أبو محمد') && ma.to === 'omistaja@alsham.fi');
  assert.ok(F.autoChaseDue(miss, today));
  F.logChase(store, b, miss, m1);
  const after = F.missingDocs(store, b, today);
  assert.strictEqual(after.chases.length, 1);
  const sentAt = Date.parse(after.lastChase.replace(' ', 'T') + 'Z');
  assert.ok(!F.autoChaseDue({ ...after, overdue: true }, new Date(sentAt + 1 * 864e5)), 'لا تكرار قبل 3 أيام');
  assert.ok(F.autoChaseDue({ ...after, overdue: true }, new Date(sentAt + 4 * 864e5)), 'تذكير بعد 3 أيام');
  assert.ok(!F.autoChaseDue({ ...after, overdue: true, chases: [1, 2, 3] }, new Date(sentAt + 9 * 864e5)), 'ثلاث مرات كحد أقصى');
  console.log('✓ رسائل المطالبة');

  // 9) مواعيد ALV (يوم 12 من الشهر الثاني، والسنوي نهاية فبراير، مع تأجيل العطل)
  assert.strictEqual(F.nextBusinessDay('2026-02-28'), '2026-03-02', 'مثال Vero: سنة 2025 ← 2 مارس 2026');
  assert.strictEqual(F.vatPeriods('year', new Date('2026-01-15T00:00:00Z'))[0].due, '2026-03-02');
  const mp = F.vatPeriods('month', new Date('2026-12-08T00:00:00Z'));
  assert.strictEqual(mp.find((p) => p.label === '2026-11').due, '2027-01-12');
  assert.strictEqual(mp.find((p) => p.label === '2026-10').due, '2026-12-14', '12 ديسمبر 2026 سبت ← الاثنين');
  const qp = F.vatPeriods('quarter', new Date('2026-06-01T00:00:00Z'));
  assert.ok(qp.some((p) => p.label === 'Q1/2026' && p.due === '2026-05-12'));
  assert.strictEqual(F.nextBusinessDay('2026-12-24'), '2026-12-28');
  const cal = F.taxCalendar(store, today);
  assert.ok(cal.some((x) => x.clientId === a && x.period === '2026-11' && x.status === 'upcoming'));
  ledger.lockPeriod(a, '2026-10');
  assert.ok(F.taxCalendar(store, today).find((x) => x.clientId === a && x.period === '2026-10').filed);
  console.log('✓ مواعيد ALV');

  // 10) الترحيل من بيانات المرحلة 1: إضافة الأعمدة للقواعد القديمة
  store.lock();
  const s2b = new Store(path.join(tmp, 'data'));
  await s2b.init();
  assert.ok(s2b.unlock('salasana123'));
  assert.strictEqual(s2b.getClient(a).language, 'ar');
  console.log('✓ الحفظ وإعادة الفتح');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('\nكل اختبارات المرحلة 2 نجحت');
})().catch((e) => { console.error('✗', e); process.exit(1); });
