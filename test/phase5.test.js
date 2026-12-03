// اختبارات 0.5: الترخيص، التنبيهات، المساعد، إشعار الدائن
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { Store, all, get } = require('../src/core/store');
const { Folders } = require('../src/core/folders');
const { Ledger } = require('../src/core/ledger');
const { saveClient } = require('../src/core/clients');
const L = require('../src/core/license');
const I = require('../src/core/insights');
const P = require('../src/core/providers');
const { Invoicing, invoiceHtml } = require('../src/core/invoicing');
const { emptyDoc } = require('../src/core/ai');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kjr5-'));
// مفتاح اختبار مستقل (لا نحتاج المفتاح الحقيقي)
const kp = crypto.generateKeyPairSync('ed25519');
const PRIV = kp.privateKey.export({ type: 'pkcs8', format: 'pem' });
const PUB = kp.publicKey.export({ type: 'spki', format: 'pem' });
const doc = (type, party, num, date, net, account = '4000') => ({ ...emptyDoc(type), party: { name: party, y_tunnus: '' }, invoice_number: num, invoice_date: date,
  lines: [{ description: 'x', account: type === 'sales' ? null : account, net, vat_rate: 0, vat: 0 }], totals: { net, vat: 0, gross: net } });

(async () => {
  const store = new Store(path.join(tmp, 'data'));
  await store.init();
  store.setup('salasana123');
  const folders = new Folders(path.join(tmp, 'Desktop'));
  folders.ensure();
  const ledger = new Ledger({ store, folders });

  // ===== 1) الترخيص =====
  const key = L.signLicense({ id: 'abc', name: 'Tilitoimisto Test', plan: 'starter', expires: '2099-01-01', issued: '2026-12-02' }, PRIV);
  assert.ok(key.startsWith('KJR1-'));
  assert.strictEqual(L.parseLicense(key, PUB).plan, 'starter');
  const [head, sig] = key.split('.');
  const forged = 'KJR1-' + Buffer.from(JSON.stringify({ id: 'abc', plan: 'office', expires: null })).toString('base64url') + '.' + sig;
  assert.throws(() => L.parseLicense(forged, PUB), /التوقيع/);
  assert.throws(() => L.parseLicense(key), /التوقيع/, 'مفتاح موقّع بمفتاح آخر يُرفض');
  assert.throws(() => L.parseLicense('hello'), /صيغة/);
  // التجربة
  let st = L.status(store, new Date('2026-12-02T10:00:00Z'), PUB);
  assert.deepStrictEqual([st.mode, st.daysLeft, st.active], ['trial', 30, true]);
  st = L.status(store, new Date('2026-12-30T10:00:00Z'), PUB);
  assert.deepStrictEqual([st.mode, st.daysLeft], ['trial', 2]);
  st = L.status(store, new Date('2027-01-05T10:00:00Z'), PUB);
  assert.deepStrictEqual([st.mode, st.active], ['expired', false]);
  // التفعيل والحدود
  L.activate(store, key, PUB);
  st = L.status(store, new Date('2027-01-05T10:00:00Z'), PUB);
  assert.deepStrictEqual([st.mode, st.plan, st.maxClients], ['licensed', 'starter', 5]);
  const expiredKey = L.signLicense({ id: 'old', plan: 'pro', expires: '2020-01-01' }, PRIV);
  assert.throws(() => L.activate(store, expiredKey, PUB), /انتهى/);
  // أداة الإصدار من سطر الأوامر
  const keyFile = path.join(tmp, 'priv.pem');
  fs.writeFileSync(keyFile, PRIV);
  const outTxt = execFileSync('node', [path.join(__dirname, '..', 'tools', 'license-tool.js'), 'issue', '--key', keyFile, '--name', 'Toimisto', '--plan', 'office', '--months', '12'], { cwd: tmp }).toString();
  const issued = outTxt.match(/KJR1-[A-Za-z0-9_.-]+/)[0];
  const lp = L.parseLicense(issued, PUB);
  assert.deepStrictEqual([lp.plan, lp.name], ['office', 'Toimisto']);
  assert.ok(fs.readFileSync(path.join(tmp, 'licenses-issued.csv'), 'utf8').includes(lp.id));
  // المفتاح العام المضمّن في التطبيق صالح للتحقق
  assert.ok(L.PUBLIC_KEY.includes('BEGIN PUBLIC KEY'));
  crypto.createPublicKey(L.PUBLIC_KEY);
  console.log('✓ الترخيص: التوقيع، التزوير، التجربة 30 يوماً، الانتهاء، الحدود، أداة الإصدار');

  // ===== 2) التنبيهات =====
  const a = saveClient(store, folders, { name: 'Ravintola Testi Oy' });
  const post = (d) => ledger.approve(a, ledger.createManual(a, d, null), d);
  const fresh = I.docInsights(store, a, doc('purchase', 'Kesko', 'K1', '2026-09-01', 100));
  assert.ok(fresh.some((i) => i.kind === 'new_vendor'));
  post(doc('purchase', 'Kesko', 'K1', '2026-09-01', 100));
  post(doc('purchase', 'Kesko', 'K2', '2026-10-01', 120));
  post(doc('purchase', 'Kesko', 'K3', '2026-11-01', 110));
  const high = I.docInsights(store, a, doc('purchase', 'Kesko', 'K4', '2026-11-20', 900));
  assert.ok(high.some((i) => i.kind === 'high_amount') && !high.some((i) => i.kind === 'new_vendor'));
  const dup = I.docInsights(store, a, doc('purchase', 'Kesko', 'K9', '2026-11-05', 110));
  assert.ok(dup.some((i) => i.kind === 'possible_duplicate'));
  assert.ok(!I.docInsights(store, a, doc('purchase', 'Kesko', 'K5', '2026-11-25', 115)).some((i) => i.level === 'warning'), 'مبلغ عادي بلا تحذير');
  const acc = I.docInsights(store, a, doc('purchase', 'Kesko', 'K6', '2026-11-26', 115, '7990'));
  assert.ok(acc.some((i) => i.kind === 'account_change'));
  post(doc('purchase', 'Kesko', 'K4', '2026-11-20', 900));
  const an = I.anomalies(store, a, 3650);
  assert.ok(an.some((x) => x.kind === 'high_amount' && x.gross === 900));
  console.log('✓ التنبيهات: مورّد جديد، مبلغ مرتفع، مكرر محتمل، تغيّر الحساب');

  // ===== 3) المساعد =====
  post(doc('sales', 'Asiakas', '1', '2026-11-10', 5000));
  const ctx = I.assistantContext(store, a, new Date('2026-12-02T10:00:00Z'));
  assert.ok(ctx.includes('Ravintola Testi Oy') && ctx.includes('2026-11;3050') && ctx.includes('Kesko;4;1230'));
  let sent;
  const r = await P.ask({ provider: 'gemini', apiKey: 'k', model: 'gemini-3.8-flash', system: I.ASSISTANT_SYSTEM, prompt: ctx + '\n\nكم المبيعات؟',
    fetchImpl: async (u, o) => { sent = JSON.parse(o.body); return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'المبيعات 5 000,00 €' }] } }], usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 20 } }) }; } });
  assert.strictEqual(r.text, 'المبيعات 5 000,00 €');
  assert.ok(sent.contents[0].parts[0].text.includes('كم المبيعات') && !JSON.stringify(sent).includes('inlineData'), 'نص فقط بلا ملفات');
  const rc = await P.ask({ provider: 'claude', apiKey: 'k', model: 'claude-sonnet-5-5', system: 's', prompt: 'p', sleep: async () => {},
    fetchImpl: async (u, o) => (JSON.parse(o.body).model === 'claude-sonnet-5-5' ? { ok: false, status: 529, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'ok' }], usage: {} }) }) });
  assert.strictEqual(rc.fallback, 'claude-haiku-5-5');
  console.log('✓ المساعد: سياق الأرقام المجمّعة، Gemini و Claude، النموذج الاحتياطي');

  // ===== 4) إشعار الدائن =====
  store.withMaster(() => {});
  saveClient(store, folders, { id: a, name: 'Ravintola Testi Oy', iban: 'FI2112345600000785', address: 'Katu 1' });
  const inv = new Invoicing({ store, ledger });
  const form = { date: '2026-11-15', customer: { name: 'Ostaja Oy', email: 'o@o.fi' }, items: [{ description: 'Catering', qty: 2, price: 100, vat_rate: 13.5 }, { description: 'Juoma', qty: 4, price: 5, vat_rate: 25.5 }] };
  const i1 = inv.issue(a, form, null);
  const plBefore = ledger.profitLoss(a, '2026-11-01', '2026-11-30').totalRevenue;
  const docId = get(store.client(a), "SELECT id FROM documents WHERE source='issued'").id;
  const cf = inv.creditForm(a, docId, { reason: 'Peruttu tilaus' });
  assert.deepStrictEqual(cf.items.map((x) => x.qty), [-2, -4]);
  const cb = inv.build(a, cf);
  assert.deepStrictEqual(cb.doc.totals, { net: -220, vat: -32.1, gross: -252.1 });
  assert.ok(invoiceHtml(cb).includes('HYVITYSLASKU') && invoiceHtml(cb).includes('Hyvitettävä lasku') && !invoiceHtml(cb).includes('Virtuaaliviivakoodi'));
  const cr = inv.credit(a, docId, { reason: 'Peruttu tilaus', date: '2026-11-20' }, null);
  assert.strictEqual(cr.number, String(Number(i1.number) + 1));
  const cl = all(store.client(a), 'SELECT * FROM lines WHERE voucher_id=?', [cr.voucherId]);
  assert.strictEqual(cl.find((l) => l.account === '1700').credit, 252.1, 'الذمم تُخفّض');
  assert.strictEqual(cl.find((l) => l.account === '3010').debit, 200);
  assert.strictEqual(ledger.profitLoss(a, '2026-11-01', '2026-11-30').totalRevenue, plBefore - 220);
  const list = inv.issued(a);
  assert.strictEqual(list.find((x) => x.doc.invoice_number === i1.number).doc.credited_by, cr.number);
  assert.throws(() => inv.creditForm(a, docId), /أُلغيت مسبقاً/);
  assert.throws(() => inv.creditForm(a, list.find((x) => x.doc.credit_of).id), /إشعار دائن/);
  const vat = ledger.vatSummary(a, '2026-11-01', '2026-11-30');
  assert.ok(vat.sales.every((s) => s.rate === 0 || Math.abs(s.tax) < 0.005), 'ضريبة الفاتورة والإشعار تتعادل');
  console.log('✓ إشعار الدائن: مبالغ سالبة، قيد عكسي للمبيعات، تعادل الضريبة، منع التكرار');

  store.lock();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('\nكل اختبارات 0.5 نجحت');
})().catch((e) => { console.error('✗', e); process.exit(1); });
