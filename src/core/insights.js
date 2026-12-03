// تنبيهات غير طبيعية + سياق بيانات المساعد الذكي
const { all, get } = require('./store');
const { partyKey } = require('./intake');

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fmt = (n) => Number(n).toLocaleString('fi-FI', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function approvedDocs(db) {
  return all(db, "SELECT id, doc_type, final_json FROM documents WHERE status='approved' AND final_json IS NOT NULL")
    .map((d) => ({ id: d.id, doc: JSON.parse(d.final_json) }))
    .filter((d) => d.doc && d.doc.party);
}

// تنبيهات لمستند واحد قبل ترحيله (تظهر في شاشة المراجعة)
function docInsights(store, clientId, doc, excludeId = null) {
  if (!doc || doc.doc_type === 'sales' || !doc.party) return [];
  const db = store.client(clientId);
  const key = partyKey(doc.party);
  if (!key) return [];
  const gross = r2(doc.totals?.gross);
  const prev = approvedDocs(db).filter((d) => d.id !== excludeId && d.doc.doc_type !== 'sales' && partyKey(d.doc.party) === key);
  const out = [];
  if (!prev.length) out.push({ level: 'info', kind: 'new_vendor', text: `مورّد جديد: لم تُرحّل له فواتير من قبل. تأكد من الحساب ومن صحة المورّد.` });
  if (prev.length >= 3 && gross > 0) {
    const avg = prev.reduce((s, d) => s + Number(d.doc.totals.gross || 0), 0) / prev.length;
    if (gross > avg * 2 && gross - avg > 50) out.push({ level: 'warning', kind: 'high_amount', text: `المبلغ ${fmt(gross)} € أعلى من ضعف المعتاد لهذا المورّد (المتوسط ${fmt(avg)} € من ${prev.length} فواتير).` });
  }
  const t = Date.parse(doc.invoice_date || '');
  const dup = prev.find((d) => r2(d.doc.totals.gross) === gross && Math.abs(Date.parse(d.doc.invoice_date) - t) <= 45 * 864e5 && d.doc.invoice_number !== doc.invoice_number);
  if (dup && gross) out.push({ level: 'warning', kind: 'possible_duplicate', text: `فاتورة مكررة محتملة: نفس المبلغ ${fmt(gross)} € لنفس المورّد بتاريخ ${dup.doc.invoice_date} (رقم ${dup.doc.invoice_number || '—'}).` });
  const rule = get(db, 'SELECT account FROM vendor_rules WHERE party_key=?', [key]);
  const acc = doc.lines?.[0]?.account;
  if (rule && acc && rule.account !== acc) out.push({ level: 'info', kind: 'account_change', text: `هذا المورّد يُرحّل عادة على الحساب ${rule.account}، والمختار الآن ${acc}.` });
  return out;
}

// تنبيهات على المستندات المرحّلة مؤخراً (لوحة التحكم وتبويب النواقص)
function anomalies(store, clientId, days = 60) {
  const docs = approvedDocs(store.client(clientId)).filter((d) => d.doc.doc_type !== 'sales');
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const out = [];
  for (const d of docs.filter((x) => (x.doc.invoice_date || '') >= since)) {
    const others = docs.filter((x) => x.id !== d.id && (x.doc.invoice_date || '') < (d.doc.invoice_date || ''));
    for (const i of docInsights(store, clientId, d.doc, d.id)) {
      if (i.kind === 'account_change') continue;
      if (i.kind === 'new_vendor' && others.length < 3) continue; // في البداية كل المورّدين جدد
      if (i.kind === 'possible_duplicate' && others.every((o) => partyKey(o.doc.party) !== partyKey(d.doc.party))) continue;
      out.push({ ...i, docId: d.id, party: d.doc.party.name, date: d.doc.invoice_date, gross: d.doc.totals.gross });
    }
  }
  return out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

// ===== سياق المساعد: أرقام مجمّعة فقط، بلا ملفات =====
function assistantContext(store, clientId, today = new Date()) {
  const db = store.client(clientId);
  const c = store.getClient(clientId);
  const from = new Date(Date.UTC(today.getUTCFullYear() - 2, today.getUTCMonth(), 1)).toISOString().slice(0, 10);
  const monthly = all(db, `SELECT substr(v.date,1,7) m, a.number, a.name_fi, a.name_ar, a.type, ROUND(SUM(l.debit)-SUM(l.credit),2) dc
    FROM lines l JOIN vouchers v ON v.id=l.voucher_id JOIN accounts a ON a.number=l.account
    WHERE v.date>=? GROUP BY m, a.number ORDER BY m, a.number`, [from]);
  const pl = monthly.filter((r) => r.type === 'revenue' || r.type === 'expense')
    .map((r) => `${r.m};${r.number} ${r.name_fi} / ${r.name_ar};${r.type === 'revenue' ? r2(-r.dc) : r2(r.dc)}`);
  const docs = approvedDocs(db);
  const yearAgo = new Date(today.getTime() - 365 * 864e5).toISOString().slice(0, 10);
  const byParty = (type) => {
    const m = {};
    for (const d of docs.filter((x) => (type === 'sales') === (x.doc.doc_type === 'sales') && (x.doc.invoice_date || '') >= yearAgo)) {
      const k = d.doc.party.name;
      (m[k] ||= { n: 0, net: 0 }); m[k].n++; m[k].net += Number(d.doc.totals.net || 0);
    }
    return Object.entries(m).sort((a, b) => b[1].net - a[1].net).slice(0, 25).map(([k, v]) => `${k};${v.n};${r2(v.net)}`);
  };
  const balances = all(db, `SELECT a.number, a.name_fi, a.name_ar, a.type, ROUND(SUM(l.debit)-SUM(l.credit),2) dc FROM lines l JOIN vouchers v ON v.id=l.voucher_id JOIN accounts a ON a.number=l.account
    WHERE a.type IN ('asset','liability','equity') GROUP BY a.number HAVING ABS(dc)>0.004 ORDER BY a.number`).map((r) => `${r.number} ${r.name_fi} / ${r.name_ar};${r.type === 'asset' ? r.dc : r2(-r.dc)}`);
  const open = all(db, "SELECT final_json FROM documents WHERE status='approved' AND paid_voucher_id IS NULL AND final_json IS NOT NULL")
    .map((d) => JSON.parse(d.final_json)).filter((d) => !d.paid)
    .map((d) => `${d.doc_type === 'sales' ? 'myyntisaaminen' : 'ostovelka'};${d.party?.name};${d.invoice_number};${d.invoice_date};${d.due_date || ''};${d.totals?.gross}`);
  const pending = get(db, "SELECT COUNT(*) n FROM documents WHERE status='review'").n;
  return [
    `Asiakas/العميل: ${c.name} (${c.legal_form}, Y-tunnus ${c.y_tunnus || '-'}), ALV-kausi ${c.vat_period}. Tänään ${today.toISOString().slice(0, 10)}.`,
    `Odottaa tarkastusta / بانتظار المراجعة: ${pending}`,
    `## Tuloslaskelma kuukausittain (kk;tili;euro, tulot ja kulut positiivisina)\n${pl.join('\n') || '-'}`,
    `## Toimittajat 12 kk (nimi;kpl;veroton)\n${byParty('purchase').join('\n') || '-'}`,
    `## Asiakkaat 12 kk (nimi;kpl;veroton)\n${byParty('sales').join('\n') || '-'}`,
    `## Tasetilien saldot nyt (tili;saldo)\n${balances.join('\n') || '-'}`,
    `## Avoimet laskut (laji;osapuoli;nro;pvm;eräpäivä;summa)\n${open.slice(0, 40).join('\n') || '-'}`,
  ].join('\n\n');
}

const ASSISTANT_SYSTEM = `You are the bookkeeping assistant inside Kirjuri Pro, helping a Finnish accountant with ONE client's books.
Answer ONLY from the data provided. If the data does not contain the answer, say so plainly and say what is missing.
Answer in the language of the question (Arabic by default), short and concrete, with euro amounts formatted like 1 234,56 €.
When you compute something, show the figures you used in one line. Never invent transactions. You give information, not legal or tax advice.`;

module.exports = { docInsights, anomalies, assistantContext, ASSISTANT_SYSTEM };
