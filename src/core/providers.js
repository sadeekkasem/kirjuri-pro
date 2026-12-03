// مزوّدا الذكاء الاصطناعي: Claude و Gemini — القراءة، اختبار المفتاح، وأسعار تقدير التكلفة
const fs = require('fs');
const path = require('path');
const { extractWithClaude, SYSTEM, buildPrompt, parseJson, MEDIA } = require('./ai');

// الأسعار بالدولار لكل مليون رمز (إدخال / إخراج) مع تواريخ سريان — تقدير فقط
const PRICES = [
  { model: 'claude-sonnet-5-5', in: 2, out: 10 },
  { model: 'claude-haiku-5-5', in: 0.1, out: 0.5 },
  { model: 'claude-opus-5-5', in: 4, out: 20 },
  { model: 'gemini-3.8-flash', in: 0.75, out: 3.75, to: '2026-12-31' },
  { model: 'gemini-3.8-flash', in: 1.5, out: 7.5, from: '2027-01-01' },
  { model: 'gemini-3.5-flash-lite', in: 0.3, out: 2.5 },
  { model: 'gemini-3.1-flash-lite', in: 0.25, out: 1.5 },
];

const PROVIDERS = {
  claude: { label: 'Claude (Anthropic)', models: ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'], default: 'claude-sonnet-5-5', keyUrl: 'https://console.anthropic.com/settings/keys', billingUrl: 'https://console.anthropic.com/settings/billing' },
  gemini: { label: 'Gemini (Google)', models: ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'], default: 'gemini-3.8-flash', keyUrl: 'https://aistudio.google.com/apikey', billingUrl: 'https://aistudio.google.com/usage' },
};

function priceFor(model, date = new Date().toISOString().slice(0, 10)) {
  return PRICES.find((p) => p.model === model && (!p.from || date >= p.from) && (!p.to || date <= p.to)) || null;
}

// التكلفة التقديرية بالدولار؛ Gemini المجاني = 0
function costOf(model, usage, { date, geminiTier } = {}) {
  if (String(model).startsWith('gemini') && geminiTier !== 'paid') return 0;
  const p = priceFor(model, date);
  if (!p || !usage) return null;
  return ((usage.input || 0) * p.in + (usage.output || 0) * p.out) / 1e6;
}

async function extractWithGemini({ apiKey, model, filePath, clients, accounts, fetchImpl = fetch }) {
  const media = MEDIA[path.extname(filePath).toLowerCase()];
  if (!media) throw new Error('نوع ملف غير مدعوم');
  const data = fs.readFileSync(filePath).toString('base64');
  const m = model || PROVIDERS.gemini.default;
  const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: media, data } }, { text: buildPrompt(clients, accounts) }] }],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 8192, temperature: 0 },
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body?.error?.message || 'غير معروف';
    const hint = /API key not valid|API_KEY_INVALID/i.test(msg) ? 'مفتاح Gemini غير صحيح'
      : res.status === 429 ? 'تجاوزت حد Gemini (الحصة المجانية اليومية أو الدقيقة) — انتظر أو فعّل الدفع'
      : res.status === 503 || res.status === 500 ? 'خوادم Gemini مزدحمة مؤقتاً' : res.status === 404 ? 'اسم النموذج غير صحيح' : res.status === 403 ? 'المفتاح لا يملك صلاحية — فعّل Gemini API لمشروعه' : '';
    const err = new Error(`Gemini (${res.status}): ${hint || msg}`);
    err.usage = { input: 0, output: 0 };
    err.status = res.status;
    throw err;
  }
  const u = body.usageMetadata || {};
  const usage = { input: u.promptTokenCount || 0, output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) };
  const text = (body.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('\n');
  if (!text) { const e = new Error('Gemini لم يُرجع نصاً (' + (body.candidates?.[0]?.finishReason || body.promptFeedback?.blockReason || '؟') + ')'); e.usage = usage; throw e; }
  try { return { raw: parseJson(text), usage }; } catch (e) { e.usage = usage; throw e; }
}

// نماذج احتياطية أخف عند الازدحام
const FALLBACK = { gemini: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'], claude: ['claude-haiku-5-5'] };
const TRANSIENT = [429, 500, 502, 503, 504, 529];

// قراءة مع إعادة المحاولة عند الازدحام ثم الانتقال لنموذج أخف
async function extract(opts) {
  const prov = opts.provider === 'gemini' ? 'gemini' : 'claude';
  return withRetry(prov, opts, prov === 'gemini' ? extractWithGemini : extractWithClaude);
}

// سؤال نصي (المساعد) — نفس آلية إعادة المحاولة
async function ask(opts) {
  const prov = opts.provider === 'gemini' ? 'gemini' : 'claude';
  return withRetry(prov, opts, prov === 'gemini' ? askGemini : askClaude);
}

async function askClaude({ apiKey, model, system, prompt, fetchImpl = fetch }) {
  const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 2000, system, messages: [{ role: 'user', content: prompt }] }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(`Claude (${res.status}): ${body?.error?.message || ''}`); err.status = res.status; err.usage = { input: 0, output: 0 }; throw err; }
  return { text: (body.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'), usage: { input: body.usage?.input_tokens || 0, output: body.usage?.output_tokens || 0 } };
}

async function askGemini({ apiKey, model, system, prompt, fetchImpl = fetch }) {
  const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 4096, temperature: 0.2 } }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(`Gemini (${res.status}): ${body?.error?.message || ''}`); err.status = res.status; err.usage = { input: 0, output: 0 }; throw err; }
  const u = body.usageMetadata || {};
  return { text: (body.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('\n'), usage: { input: u.promptTokenCount || 0, output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) } };
}

async function withRetry(prov, opts, one) {
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const first = opts.model || PROVIDERS[prov].default;
  const chain = [first, ...(opts.fallback === false ? [] : FALLBACK[prov].filter((m) => m !== first))];
  let lastErr;
  for (let mi = 0; mi < chain.length; mi++) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await one({ ...opts, model: chain[mi] });
        return { ...r, model: chain[mi], fallback: mi > 0 ? chain[mi] : null };
      } catch (e) {
        lastErr = e;
        if (!TRANSIENT.includes(e.status)) throw e;
        if (e.status === 429 || attempt === 2) break; // الحصة: لا فائدة من التكرار على نفس النموذج
        await sleep([2000, 5000][attempt]);
      }
    }
  }
  throw lastErr;
}

// اختبار المفتاح بطلب قائمة النماذج (لا يستهلك رموزاً)
async function testKey({ provider, apiKey, fetchImpl = fetch }) {
  if (!apiKey) return { ok: false, message: 'لا يوجد مفتاح محفوظ' };
  try {
    const res = provider === 'gemini'
      ? await fetchImpl('https://generativelanguage.googleapis.com/v1beta/models?pageSize=50', { headers: { 'x-goog-api-key': apiKey } })
      : await fetchImpl('https://api.anthropic.com/v1/models?limit=50', { headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      const ids = (body.data || body.models || []).map((m) => String(m.id || m.name || '').replace(/^models\//, '')).filter(Boolean);
      return { ok: true, message: 'المفتاح يعمل', models: ids };
    }
    const msg = body?.error?.message || '';
    if (res.status === 401 || /API key not valid|invalid x-api-key/i.test(msg)) return { ok: false, message: 'المفتاح غير صحيح' };
    if (res.status === 403) return { ok: false, message: 'المفتاح لا يملك صلاحية: ' + msg };
    return { ok: false, message: `خطأ ${res.status}: ${msg}` };
  } catch (e) {
    return { ok: false, message: 'لا يوجد اتصال بالإنترنت أو الخادم محجوب: ' + e.message };
  }
}

module.exports = { PROVIDERS, PRICES, priceFor, costOf, extract, ask, extractWithGemini, testKey, FALLBACK };
