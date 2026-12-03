// اختبارات 0.3: Gemini، اختبار المفتاح، الاستهلاك والميزانية، إعادة القراءة، بطاقات لوحة التحكم
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { Store, get, all } = require('../src/core/store');
const { Folders } = require('../src/core/folders');
const { Intake } = require('../src/core/intake');
const { Ledger } = require('../src/core/ledger');
const { saveClient } = require('../src/core/clients');
const P = require('../src/core/providers');
const U = require('../src/core/usage');
const F = require('../src/core/followup');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kjr3-'));
const RAW = {
  doc_kind: 'invoice', seller: { name: 'Kesko Oyj', y_tunnus: '0109862-8' }, buyer: { name: 'Testi Oy', y_tunnus: '1234567-8' },
  invoice_number: 'G-1', invoice_date: '2026-11-20', due_date: null, currency: 'EUR', iban: null, reference: null, paid: false,
  lines: [{ description: 'Ruoka', net: 100, vat_rate: 13.5, vat: 13.5 }], totals: { net: 100, vat: 13.5, gross: 113.5 },
  client_id: null, client_role: null, suggested_account: '4000', confidence: {}, notes: null,
};
const res = (status, body) => ({ ok: status < 300, status, json: async () => body });

(async () => {
  // 1) Gemini: شكل الطلب، قراءة الرد، الرموز (مع رموز التفكير)
  const pdf = path.join(tmp, 'a.pdf');
  fs.writeFileSync(pdf, '%PDF fake');
  let sent;
  const gfetch = async (url, opt) => { sent = { url, opt, body: JSON.parse(opt.body) };
    return res(200, { candidates: [{ content: { parts: [{ text: '```json\n' + JSON.stringify(RAW) + '\n```' }] } }], usageMetadata: { promptTokenCount: 1800, candidatesTokenCount: 400, thoughtsTokenCount: 200 } }); };
  const g = await P.extract({ provider: 'gemini', apiKey: 'AIzaTEST', model: 'gemini-3.8-flash', filePath: pdf, clients: [], accounts: [], fetchImpl: gfetch });
  assert.ok(sent.url.endsWith('/models/gemini-3.8-flash:generateContent'));
  assert.strictEqual(sent.opt.headers['x-goog-api-key'], 'AIzaTEST');
  assert.strictEqual(sent.body.contents[0].parts[0].inlineData.mimeType, 'application/pdf');
  assert.strictEqual(sent.body.generationConfig.responseMimeType, 'application/json');
  assert.strictEqual(g.raw.invoice_number, 'G-1');
  assert.deepStrictEqual(g.usage, { input: 1800, output: 600 });
  await assert.rejects(P.extract({ provider: 'gemini', apiKey: 'x', filePath: pdf, clients: [], accounts: [], fetchImpl: async () => res(400, { error: { message: 'API key not valid. Please pass a valid API key.' } }) }), /مفتاح Gemini غير صحيح/);
  await assert.rejects(P.extract({ provider: 'gemini', apiKey: 'x', filePath: pdf, clients: [], accounts: [], fetchImpl: async () => res(429, { error: { message: 'quota' } }) }), /تجاوزت حد Gemini/);
  // Claude بنفس الواجهة
  const c = await P.extract({ provider: 'claude', apiKey: 'sk-ant-x', model: 'claude-sonnet-5-5', filePath: pdf, clients: [], accounts: [],
    fetchImpl: async () => res(200, { content: [{ type: 'text', text: JSON.stringify(RAW) }], usage: { input_tokens: 2000, output_tokens: 500 } }) });
  assert.deepStrictEqual(c.usage, { input: 2000, output: 500 });
  await assert.rejects(P.extract({ provider: 'claude', apiKey: 'bad', filePath: pdf, clients: [], accounts: [], fetchImpl: async () => res(401, { error: { message: 'invalid x-api-key' } }) }), /مفتاح Claude غير صحيح/);
  console.log('✓ Gemini و Claude بواجهة واحدة');

  // 2) اختبار المفتاح
  const t1 = await P.testKey({ provider: 'gemini', apiKey: 'AIza', fetchImpl: async () => res(200, { models: [{ name: 'models/gemini-3.8-flash' }] }) });
  assert.ok(t1.ok && t1.models.includes('gemini-3.8-flash'));
  const t2 = await P.testKey({ provider: 'claude', apiKey: 'sk-ant-bad', fetchImpl: async () => res(401, { error: { message: 'invalid x-api-key' } }) });
  assert.deepStrictEqual([t2.ok, t2.message], [false, 'المفتاح غير صحيح']);
  assert.strictEqual((await P.testKey({ provider: 'claude', apiKey: '' })).ok, false);
  const t3 = await P.testKey({ provider: 'claude', apiKey: 'k', fetchImpl: async () => { throw new Error('ENOTFOUND'); } });
  assert.ok(/اتصال/.test(t3.message));
  console.log('✓ اختبار المفتاح');

  // 3) التكلفة التقديرية والأسعار حسب التاريخ
  assert.strictEqual(P.costOf('claude-sonnet-5-5', { input: 1e6, output: 1e6 }), 12);
  assert.strictEqual(P.costOf('gemini-3.8-flash', { input: 1e6, output: 1e6 }, { geminiTier: 'free' }), 0);
  assert.strictEqual(P.costOf('gemini-3.8-flash', { input: 1e6, output: 1e6 }, { geminiTier: 'paid', date: '2026-12-15' }), 4.5);
  assert.strictEqual(P.costOf('gemini-3.8-flash', { input: 1e6, output: 1e6 }, { geminiTier: 'paid', date: '2027-01-02' }), 9);
  assert.strictEqual(P.costOf('unknown-model', { input: 1, output: 1 }), null);
  console.log('✓ حساب التكلفة');

  // 4) سجل الاستهلاك، الميزانية، والإيقاف
  const store = new Store(path.join(tmp, 'data'));
  await store.init();
  store.setup('salasana123');
  const folders = new Folders(path.join(tmp, 'Desktop'));
  folders.ensure();
  const client = saveClient(store, folders, { name: 'Testi Oy', y_tunnus: '1234567-8' });
  let calls = 0;
  let mode = 'ok';
  const intake = new Intake({
    store, folders, log: { error: (...a) => { throw a[2]; } },
    getAi: () => ({ provider: 'claude', apiKey: 'sk-ant-x', model: 'claude-sonnet-5-5' }),
    extract: async () => { calls++; if (mode === 'fail') { const e = new Error('Claude (500): x'); e.usage = { input: 0, output: 0 }; throw e; } return { raw: RAW, usage: { input: 250000, output: 50000 } }; },
    onUsage: (u) => U.logUsage(store, u),
    aiBlocked: () => (U.overBudget(store) ? 'تجاوزت الميزانية' : null),
  });
  const drop = (name) => { const f = folders.p('01_الوارد', 'Testi_Oy', name); fs.writeFileSync(f, '%PDF ' + name); return intake.process(f); };
  const r1 = await drop('1.pdf');
  assert.strictEqual(r1.status, 'review');
  let st = U.monthStats(store);
  assert.deepStrictEqual([st.requests, st.ok_count, st.input, st.output], [1, 1, 250000, 50000]);
  assert.ok(Math.abs(st.cost - 1.0) < 1e-9, '250k×2$ + 50k×10$ = 1.00$');
  mode = 'fail';
  await drop('2.pdf');
  st = U.monthStats(store);
  assert.deepStrictEqual([st.requests, st.ok_count], [2, 1]);
  assert.strictEqual(st.recent[0].ok, 0);
  // الميزانية
  store.setSetting('ai_budget_usd', '1.5');
  st = U.monthStats(store);
  assert.ok(Math.abs(st.pct - 66.666) < 0.01 && Math.abs(st.remaining - 0.5) < 1e-9);
  mode = 'ok';
  await drop('3.pdf');
  assert.ok(!U.overBudget(store), 'الإيقاف غير مفعّل');
  store.setSetting('ai_stop_on_budget', '1');
  assert.ok(U.overBudget(store), '2.00$ ≥ 1.50$');
  const before = calls;
  const r4 = await drop('4.pdf');
  assert.strictEqual(calls, before, 'لا طلب جديد بعد بلوغ الميزانية');
  assert.ok(/الميزانية/.test(get(store.client(client), 'SELECT ai_error e FROM documents WHERE id=?', [r4.id]).e));
  console.log('✓ سجل الاستهلاك والميزانية وإيقاف القراءة');

  // 5) إعادة القراءة بعد رفع الميزانية
  store.setSetting('ai_budget_usd', '100');
  const doc = await intake.reread(client, r4.id);
  assert.strictEqual(doc.invoice_number, 'G-1');
  const d4 = get(store.client(client), 'SELECT * FROM documents WHERE id=?', [r4.id]);
  assert.ok(d4.extracted_json && !d4.ai_error && !d4.final_json);
  await assert.rejects(intake.reread(client, 9999), /ليس بانتظار المراجعة/);
  console.log('✓ إعادة القراءة');

  // 6) بطاقات لوحة التحكم: مقدّمة، مُرحّلة، مرفوضة، بانتظار، تبليغ
  const ledger = new Ledger({ store, folders });
  const d1 = JSON.parse(get(store.client(client), 'SELECT extracted_json j FROM documents WHERE id=?', [r1.id]).j);
  ledger.approve(client, r1.id, d1);
  const docs = all(store.client(client), "SELECT id FROM documents WHERE status='review' ORDER BY id");
  ledger.reject(client, docs[0].id, 'غير واضحة');
  const info = F.missingDocs(store, client);
  F.logChase(store, client, info, { to: 'a@b.fi', subject: 's', body: 'b', level: 1 });
  const card = ledger.dashboard().find((x) => x.id === client);
  assert.deepStrictEqual([card.submitted, card.approved, card.rejected, card.review], [4, 1, 1, 2]);
  assert.strictEqual(card.chases, 1);
  assert.strictEqual(card.chasedThisPeriod, 1);
  console.log('✓ بطاقات العملاء');

  // 7) أنواع ملفات جديدة
  assert.ok(folders.isSupported('x.JFIF') && folders.isSupported('x.heic'));
  await assert.rejects(require('../src/core/ai').extractWithClaude({ apiKey: 'k', filePath: (fs.writeFileSync(path.join(tmp, 'p.heic'), 'x'), path.join(tmp, 'p.heic')), clients: [], accounts: [], fetchImpl: async () => res(200, {}) }), /HEIC/);
  console.log('✓ JFIF و HEIC');

  store.lock();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('\nكل اختبارات 0.3 نجحت');
})().catch((e) => { console.error('✗', e); process.exit(1); });

// ===== 0.3.1 =====
(async () => {
  await new Promise((r) => setTimeout(r, 1500)); // بعد انتهاء الاختبارات السابقة
  const { validate, emptyDoc } = require('../src/core/ai');
  const empty = emptyDoc('purchase');
  const v = validate(empty);
  assert.ok(!v.ok && v.errors.some((e) => e.includes('المبلغ صفر')) && v.errors.some((e) => e.includes('اسم المورّد')), 'المستند الفارغ لا يُرحّل');

  // إعادة المحاولة ثم النموذج الاحتياطي
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'kjr31-'));
  const pdf = path.join(tmp2, 'a.pdf');
  fs.writeFileSync(pdf, '%PDF');
  const okBody = { candidates: [{ content: { parts: [{ text: JSON.stringify(RAW) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } };
  const seen = [];
  const busyThenLite = async (url) => { const m = url.match(/models\/([^:]+)/)[1]; seen.push(m); return m === 'gemini-3.8-flash' ? res(503, { error: { message: 'high demand' } }) : res(200, okBody); };
  const sleeps = [];
  const r = await P.extract({ provider: 'gemini', apiKey: 'k', model: 'gemini-3.8-flash', filePath: pdf, clients: [], accounts: [], fetchImpl: busyThenLite, sleep: async (ms) => sleeps.push(ms) });
  assert.deepStrictEqual(seen, ['gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']);
  assert.deepStrictEqual(sleeps, [2000, 5000]);
  assert.strictEqual(r.fallback, 'gemini-3.5-flash-lite');
  // نجاح بعد إعادة محاولة واحدة على نفس النموذج
  let n = 0;
  const r2 = await P.extract({ provider: 'gemini', apiKey: 'k', model: 'gemini-3.8-flash', filePath: pdf, clients: [], accounts: [], sleep: async () => {}, fetchImpl: async () => (++n === 1 ? res(503, {}) : res(200, okBody)) });
  assert.strictEqual(r2.fallback, null);
  // خطأ دائم (مفتاح خطأ) لا يُعاد
  let m = 0;
  await assert.rejects(P.extract({ provider: 'gemini', apiKey: 'k', filePath: pdf, clients: [], accounts: [], sleep: async () => {}, fetchImpl: async () => { m++; return res(400, { error: { message: 'API key not valid' } }); } }), /غير صحيح/);
  assert.strictEqual(m, 1);
  // Claude مزدحم (529) ← Haiku
  const cseen = [];
  const rc = await P.extract({ provider: 'claude', apiKey: 'sk-ant-x', model: 'claude-sonnet-5-5', filePath: pdf, clients: [], accounts: [], sleep: async () => {},
    fetchImpl: async (u, o) => { const mm = JSON.parse(o.body).model; cseen.push(mm); return mm === 'claude-sonnet-5-5' ? res(529, { error: { message: 'Overloaded' } }) : res(200, { content: [{ type: 'text', text: JSON.stringify(RAW) }], usage: { input_tokens: 1, output_tokens: 1 } }); } });
  assert.strictEqual(rc.fallback, 'claude-haiku-5-5');
  fs.rmSync(tmp2, { recursive: true, force: true });
  console.log('✓ 0.3.1: منع الترحيل الفارغ، إعادة المحاولة، النموذج الاحتياطي');
})().catch((e) => { console.error('✗', e); process.exit(1); });
