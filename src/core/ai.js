// قراءة الفواتير بالذكاء الاصطناعي (Claude API بمفتاح المحاسب) + التحقق والتطبيع
const fs = require('fs');
const path = require('path');

const DEFAULT_MODEL = 'claude-sonnet-5-5';
const MEDIA = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.jfif': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic', '.heif': 'image/heif' };

const SYSTEM = `You are a meticulous bookkeeping assistant for a Finnish accounting office.
You read one invoice, receipt or credit note and return ONLY a JSON object, no prose, no code fences.
Never invent values: use null when a value is not visible. Amounts are numbers in the document currency with a dot as decimal separator; credit notes have negative amounts.
Dates are ISO YYYY-MM-DD (Finnish dates are written D.M.YYYY).`;

function buildPrompt(clients, accounts) {
  return `Extract this document into JSON with exactly this shape:
{
 "doc_kind": "invoice" | "receipt" | "credit_note" | "other",
 "seller": {"name": string|null, "y_tunnus": string|null, "vat_number": string|null},
 "buyer": {"name": string|null, "y_tunnus": string|null},
 "invoice_number": string|null,
 "invoice_date": string|null,
 "due_date": string|null,
 "currency": string,
 "iban": string|null,
 "reference": string|null,
 "paid": boolean,
 "lines": [{"description": string, "net": number, "vat_rate": number, "vat": number}],
 "totals": {"net": number, "vat": number, "gross": number},
 "client_id": number|null,
 "client_role": "seller" | "buyer" | null,
 "suggested_account": string|null,
 "confidence": {"seller": 0-1, "invoice_number": 0-1, "invoice_date": 0-1, "totals": 0-1, "lines": 0-1, "client": 0-1},
 "notes": string|null
}
Rules:
- Group lines by VAT rate if the document has many rows; at most 15 lines.
- "paid" is true for cash/card receipts or when the document says it is already paid.
- Y-tunnus format is 1234567-8. Finnish VAT number is FI12345678.
- The accounting office's clients are listed below. Set client_id to the client that appears as seller or buyer on the document (match Y-tunnus first, then name), and client_role to its role. If none match, use null.
Clients: ${JSON.stringify(clients.map((c) => ({ id: c.id, name: c.name, y_tunnus: c.y_tunnus })))}
- suggested_account: pick the best expense or revenue account number from this chart: ${JSON.stringify(accounts.filter((a) => a.type === 'expense' || a.type === 'revenue').map((a) => `${a.number} ${a.name_fi}`))}
- "notes": one short sentence in Arabic about anything unusual (missing VAT breakdown, foreign currency, handwritten, etc.), else null.`;
}

function parseJson(text) {
  let t = String(text || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const s = t.indexOf('{');
  const e = t.lastIndexOf('}');
  if (s < 0 || e < 0) throw new Error('لم يُرجع الذكاء الاصطناعي بيانات صالحة');
  return JSON.parse(t.slice(s, e + 1));
}

async function extractWithClaude({ apiKey, model, filePath, clients, accounts, fetchImpl = fetch }) {
  const ext = path.extname(filePath).toLowerCase();
  const media = MEDIA[ext];
  if (!media) throw new Error('نوع ملف غير مدعوم');
  if (/heic|heif/.test(media)) throw new Error('صور HEIC لا يقرأها Claude — حوّلها إلى JPG أو اختر Gemini في صفحة الذكاء الاصطناعي');
  const data = fs.readFileSync(filePath).toString('base64');
  const fileBlock = media === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: media, data } }
    : { type: 'image', source: { type: 'base64', media_type: media, data } };

  const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: model || DEFAULT_MODEL,
      max_tokens: 3000,
      system: SYSTEM,
      messages: [{ role: 'user', content: [fileBlock, { type: 'text', text: buildPrompt(clients, accounts) }] }],
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body?.error?.message || 'غير معروف';
    const hint = res.status === 529 || res.status === 503 ? 'خوادم Claude مزدحمة مؤقتاً' : res.status === 401 ? 'مفتاح Claude غير صحيح' : res.status === 400 && /credit|balance/i.test(msg) ? 'رصيد Claude API نفد — اشحن الرصيد من console.anthropic.com' : res.status === 429 ? 'تجاوزت حد الطلبات مؤقتاً' : res.status === 404 ? 'اسم النموذج غير صحيح' : '';
    const err = new Error(`Claude (${res.status}): ${hint || msg}`);
    err.usage = { input: 0, output: 0 };
    err.status = res.status;
    throw err;
  }
  const text = (body.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const usage = { input: body.usage?.input_tokens || 0, output: body.usage?.output_tokens || 0 };
  try { return { raw: parseJson(text), usage }; } catch (e) { e.usage = usage; throw e; }
}

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const normY = (s) => String(s || '').replace(/\s/g, '').toUpperCase();

// تحديد العميل بالتحقق البرمجي (Y-tunnus أولاً ثم الاسم) — يتقدم على رأي الذكاء الاصطناعي
function matchClient(raw, clients) {
  const sides = [['seller', raw.seller], ['buyer', raw.buyer]];
  for (const [role, p] of sides) {
    if (!p?.y_tunnus) continue;
    const c = clients.find((c) => c.y_tunnus && normY(c.y_tunnus) === normY(p.y_tunnus));
    if (c) return { client: c, role, by: 'y_tunnus' };
  }
  for (const [role, p] of sides) {
    if (!p?.name) continue;
    const n = p.name.toLowerCase();
    const c = clients.find((c) => n.includes(c.name.toLowerCase()) || c.name.toLowerCase().includes(n));
    if (c) return { client: c, role, by: 'name' };
  }
  if (raw.client_id && raw.client_role) {
    const c = clients.find((c) => c.id === Number(raw.client_id));
    if (c) return { client: c, role: raw.client_role, by: 'ai' };
  }
  return null;
}

// تحويل ناتج القراءة إلى نموذج المستند الموحّد الذي تعرضه شاشة المراجعة
function normalize(raw, role, rule, defaults = {}) {
  const isSales = role === 'seller';
  const party = isSales ? raw.buyer || {} : raw.seller || {};
  let docType = isSales ? 'sales' : raw.doc_kind === 'receipt' ? 'expense' : 'purchase';
  if (!isSales && rule?.doc_type) docType = rule.doc_type;
  const account = !isSales ? rule?.account || raw.suggested_account || defaults.purchaseAccount || '4000' : null;
  const lines = (raw.lines && raw.lines.length ? raw.lines : [{ description: '', net: raw.totals?.net, vat_rate: 25.5, vat: raw.totals?.vat }])
    .map((l) => ({ description: l.description || '', account: isSales ? null : account, net: r2(l.net), vat_rate: Number(l.vat_rate ?? 0), vat: r2(l.vat) }));
  return {
    doc_type: docType,
    paid: rule?.paid ? true : !!raw.paid,
    party: { name: party.name || '', y_tunnus: party.y_tunnus || '', vat_number: party.vat_number || '' },
    invoice_number: raw.invoice_number || '',
    invoice_date: raw.invoice_date || '',
    due_date: raw.due_date || '',
    currency: raw.currency || 'EUR',
    iban: raw.iban || '',
    reference: raw.reference || '',
    lines,
    totals: { net: r2(raw.totals?.net), vat: r2(raw.totals?.vat), gross: r2(raw.totals?.gross) },
    confidence: raw.confidence || {},
    notes: raw.notes || '',
  };
}

function emptyDoc(docType = 'purchase') {
  return {
    doc_type: docType, paid: false,
    party: { name: '', y_tunnus: '', vat_number: '' },
    invoice_number: '', invoice_date: new Date().toISOString().slice(0, 10), due_date: '',
    currency: 'EUR', iban: '', reference: '',
    lines: [{ description: '', account: docType === 'sales' ? null : '4000', net: 0, vat_rate: 25.5, vat: 0 }],
    totals: { net: 0, vat: 0, gross: 0 }, confidence: {}, notes: '',
  };
}

// فحوصات قبل العرض وقبل الترحيل — ترجع قائمة تحذيرات (errors تمنع الترحيل)
function validate(doc, validRates = []) {
  const errors = [];
  const warnings = [];
  const lines = doc.lines || [];
  if (!doc.invoice_date || !/^\d{4}-\d{2}-\d{2}$/.test(doc.invoice_date)) errors.push('تاريخ الفاتورة مفقود أو غير صحيح');
  if (!lines.length) errors.push('لا توجد سطور');
  if (!String(doc.party?.name || '').trim()) errors.push(doc.doc_type === 'sales' ? 'اسم المشتري مطلوب' : 'اسم المورّد مطلوب');
  if (!lines.some((l) => Number(l.net) || Number(l.vat)) && !Number(doc.totals?.gross)) errors.push('المبلغ صفر — لا يمكن ترحيل مستند بلا مبلغ');
  const net = r2(lines.reduce((s, l) => s + Number(l.net || 0), 0));
  const vat = r2(lines.reduce((s, l) => s + Number(l.vat || 0), 0));
  const t = doc.totals || {};
  if (Math.abs(net - r2(t.net)) > 0.02) warnings.push(`مجموع صافي السطور (${net}) لا يساوي الصافي (${r2(t.net)})`);
  if (Math.abs(vat - r2(t.vat)) > 0.02) warnings.push(`مجموع ضريبة السطور (${vat}) لا يساوي الضريبة (${r2(t.vat)})`);
  if (Math.abs(r2(t.net) + r2(t.vat) - r2(t.gross)) > 0.02) errors.push('الصافي + الضريبة لا يساوي الإجمالي');
  const rates = validRates.map((r) => Number(r.rate));
  lines.forEach((l, i) => {
    const expected = r2((Number(l.net) * Number(l.vat_rate)) / 100);
    if (Math.abs(expected - r2(l.vat)) > Math.max(0.05, Math.abs(expected) * 0.01)) warnings.push(`السطر ${i + 1}: الضريبة لا تطابق ${l.vat_rate}% من الصافي`);
    if (rates.length && !rates.includes(Number(l.vat_rate))) warnings.push(`السطر ${i + 1}: النسبة ${l.vat_rate}% غير سارية في تاريخ الفاتورة`);
    if (doc.doc_type !== 'sales' && !l.account) errors.push(`السطر ${i + 1}: لم يُحدد الحساب`);
    if (doc.doc_type !== 'sales' && ['1000', '1050', '1100'].includes(l.account) && Number(l.net) > 0 && Number(l.net) <= 1200) warnings.push(`السطر ${i + 1}: مشترى صغير (≤ 1200 €) — يمكن تسجيله مصروفاً مباشرة بدل أصل (حد 3600 € سنوياً)`);
    if (doc.doc_type !== 'sales' && ['1000', '1050', '1100'].includes(l.account)) warnings.push(`السطر ${i + 1}: سيُسجَّل كأصل ثابت ويظهر في تبويب «الأصول»`);
  });
  if (doc.due_date && doc.invoice_date && doc.due_date < doc.invoice_date) warnings.push('تاريخ الاستحقاق قبل تاريخ الفاتورة');
  if (doc.currency && doc.currency !== 'EUR') warnings.push(`العملة ${doc.currency}: حوّل المبالغ إلى يورو قبل الترحيل`);
  for (const [k, v] of Object.entries(doc.confidence || {})) if (Number(v) < 0.8) warnings.push(`ثقة منخفضة في: ${k}`);
  return { errors, warnings, ok: errors.length === 0 };
}

module.exports = { extractWithClaude, matchClient, normalize, emptyDoc, validate, parseJson, DEFAULT_MODEL, SYSTEM, buildPrompt, MEDIA };
