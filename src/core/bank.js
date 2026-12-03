// كشف الحساب البنكي: استيراد (CSV أو camt.053) ومطابقة مع الفواتير وترحيل الدفعات
const crypto = require('crypto');
const { XMLParser } = require('fast-xml-parser');
const { all, get, run } = require('./store');
const { SYS } = require('./accounts');

const cents = (n) => Math.round((Number(n) || 0) * 100);
const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const txt = (v) => (v == null ? '' : typeof v === 'object' ? String(v['#t'] ?? '') : String(v)).trim();

function parseAmount(s) {
  let t = String(s ?? '').replace(/\s| |€|EUR/gi, '');
  if (!t) return NaN;
  const neg = /^-|-$|^\(.*\)$/.test(t);
  t = t.replace(/[()+-]/g, '');
  if (t.includes(',') && t.includes('.')) t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else t = t.replace(',', '.');
  const n = Number(t);
  return neg ? -n : n;
}

function parseDate(s) {
  const t = String(s ?? '').trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = t.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}

const normRef = (s) => String(s || '').replace(/^RF\d\d/i, '').replace(/\D/g, '').replace(/^0+/, '');

// ===== CSV (OP، Nordea، S-Pankki، Aktia... وأغلب البنوك) =====
const HEADERS = {
  date: ['kirjauspäivä', 'kirjauspvm', 'arvopäivä', 'maksupäivä', 'tapahtumapäivä', 'päivämäärä', 'pvm', 'booking date', 'date', 'value date', 'transaction date'],
  amount: ['määrä eur', 'määrä euroa', 'määrä', 'summa', 'rahamäärä', 'amount', 'amount eur'],
  counterparty: ['saaja/maksaja', 'saajan/maksajan nimi', 'saaja tai maksaja', 'maksaja/saaja', 'nimi', 'saaja', 'maksaja', 'counterparty', 'payee', 'name', 'beneficiary/payer'],
  reference: ['viite', 'viitenumero', 'viitenro', 'reference', 'reference number'],
  message: ['viesti', 'selite', 'tapahtuman selite', 'tapahtumalaji', 'message', 'description', 'details'],
  archive: ['arkistointitunnus', 'arkistotunnus', 'archive id', 'archive reference', 'filing code'],
};

function splitCsvLine(line, d) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === d) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

function parseCsv(text) {
  const lines = String(text).replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) throw new Error('الملف فارغ');
  const first = lines.slice(0, 5).join('\n');
  const d = [';', '\t', ','].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  // السطر الأول الذي يحتوي عناوين معروفة (بعض البنوك تضع معلومات الحساب أولاً)
  let hi = lines.findIndex((l) => {
    const h = splitCsvLine(l, d).map((x) => x.toLowerCase());
    return h.some((x) => HEADERS.date.includes(x)) && h.some((x) => HEADERS.amount.includes(x));
  });
  if (hi < 0) throw new Error('لم أتعرّف على أعمدة الملف. العناوين الموجودة: ' + splitCsvLine(lines[0], d).join(' | '));
  const head = splitCsvLine(lines[hi], d).map((x) => x.toLowerCase());
  const col = {};
  for (const [k, names] of Object.entries(HEADERS)) {
    for (const n of names) { const i = head.indexOf(n); if (i >= 0) { col[k] = i; break; } }
  }
  const out = [];
  for (const l of lines.slice(hi + 1)) {
    const c = splitCsvLine(l, d);
    const date = parseDate(c[col.date]);
    const amount = parseAmount(c[col.amount]);
    if (!date || !Number.isFinite(amount) || amount === 0) continue;
    out.push({ date, amount: Math.round(amount * 100) / 100, counterparty: c[col.counterparty] || '', reference: c[col.reference] || '', message: c[col.message] || '', archive: c[col.archive] || '' });
  }
  return out;
}

// ===== ISO 20022 camt.053 =====
function parseCamt(xml) {
  const p = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#t', parseTagValue: false, removeNSPrefix: true });
  const doc = p.parse(String(xml));
  const stmts = arr(doc?.Document?.BkToCstmrStmt?.Stmt);
  if (!stmts.length) throw new Error('ليس ملف camt.053');
  const out = [];
  for (const st of stmts) {
    for (const e of arr(st.Ntry)) {
      const sign = txt(e.CdtDbtInd) === 'DBIT' ? -1 : 1;
      const tx = arr(e.NtryDtls?.TxDtls)[0] || {};
      const parties = tx.RltdPties || {};
      const counterparty = sign < 0 ? txt(parties.Cdtr?.Nm || parties.Cdtr?.Pty?.Nm) : txt(parties.Dbtr?.Nm || parties.Dbtr?.Pty?.Nm);
      const rmt = tx.RmtInf || {};
      const reference = txt(arr(rmt.Strd)[0]?.CdtrRefInf?.Ref);
      const message = arr(rmt.Ustrd).map(txt).join(' ') || txt(e.AddtlNtryInf);
      out.push({
        date: parseDate(txt(e.BookgDt?.Dt || e.BookgDt?.DtTm || e.ValDt?.Dt)),
        amount: Math.round(sign * Number(txt(e.Amt)) * 100) / 100,
        counterparty, reference, message,
        archive: txt(e.AcctSvcrRef || tx.Refs?.AcctSvcrRef),
      });
    }
  }
  return out.filter((t) => t.date && t.amount);
}

function parseStatement(content, fileName = '') {
  const s = String(content);
  if (/\.xml$/i.test(fileName) || /^\s*<\?xml|<Document/i.test(s.slice(0, 500))) return parseCamt(s);
  return parseCsv(s);
}

function txKey(t, seq) {
  if (t.archive) return 'A:' + t.archive;
  return 'H:' + crypto.createHash('sha1').update([t.date, t.amount, t.counterparty, t.reference, t.message, seq].join('|')).digest('hex');
}

class Bank {
  constructor({ store }) { this.store = store; }

  import(clientId, content, fileName) {
    const txs = parseStatement(content, fileName);
    if (!txs.length) throw new Error('لا توجد حركات في الملف');
    const batch = new Date().toISOString().slice(0, 19) + ' ' + (fileName || '');
    const seen = {};
    let added = 0, skipped = 0;
    this.store.withClient(clientId, (db) => {
      for (const t of txs) {
        const base = [t.date, t.amount, t.counterparty, t.reference, t.message].join('|');
        seen[base] = (seen[base] || 0) + 1;
        const key = txKey(t, seen[base]);
        if (get(db, 'SELECT id FROM bank_transactions WHERE tx_key=?', [key])) { skipped++; continue; }
        run(db, 'INSERT INTO bank_transactions(tx_key,date,amount,counterparty,reference,message,batch) VALUES(?,?,?,?,?,?,?)', [key, t.date, t.amount, t.counterparty, t.reference, t.message, batch]);
        added++;
      }
      run(db, "INSERT INTO audit(action,entity,after_json) VALUES('bank_import','bank',?)", [JSON.stringify({ file: fileName, added, skipped })]);
    });
    return { added, skipped, total: txs.length };
  }

  list(clientId, status) {
    const db = this.store.client(clientId);
    return status ? all(db, 'SELECT * FROM bank_transactions WHERE status=? ORDER BY date DESC, id DESC', [status]) : all(db, 'SELECT * FROM bank_transactions ORDER BY date DESC, id DESC LIMIT 1000');
  }

  // الفواتير المعتمدة غير المدفوعة (ذمم مفتوحة)
  openItems(clientId) {
    const db = this.store.client(clientId);
    return all(db, "SELECT id, doc_type, final_json FROM documents WHERE status='approved' AND paid_voucher_id IS NULL")
      .map((d) => ({ id: d.id, type: d.doc_type, doc: JSON.parse(d.final_json || 'null') }))
      .filter((d) => d.doc);
  }

  // اقتراحات المطابقة — لا شيء يُرحّل قبل موافقة المحاسب
  suggest(clientId) {
    const open = this.openItems(clientId);
    const txs = this.list(clientId, 'open');
    const used = new Set();
    const out = [];
    for (const t of txs) {
      const incoming = t.amount > 0;
      const cands = open.filter((d) => !used.has(d.id) && (incoming ? d.type === 'sales' : d.type !== 'sales') && cents(d.doc.totals.gross) === Math.abs(cents(t.amount)));
      const scored = cands.map((d) => {
        let score = 1;
        const why = ['المبلغ مطابق'];
        const r1 = normRef(t.reference || t.message), r2 = normRef(d.doc.reference);
        if (r2 && r1 && (r1 === r2 || String(t.message || '').replace(/\s/g, '').includes(r2))) { score += 3; why.push('الرقم المرجعي مطابق'); }
        const nm = String(d.doc.party?.name || '').toLowerCase().split(/\s+/)[0];
        if (nm && nm.length > 2 && String(t.counterparty || '').toLowerCase().includes(nm)) { score += 2; why.push('الاسم مطابق'); }
        if (d.doc.invoice_number && String(t.message || '').includes(d.doc.invoice_number)) { score += 2; why.push('رقم الفاتورة في الرسالة'); }
        const days = (Date.parse(t.date) - Date.parse(d.doc.invoice_date)) / 864e5;
        if (days >= -5 && days <= 90) score += 1;
        return { d, score, why };
      }).sort((a, b) => b.score - a.score);
      if (!scored.length) continue;
      const best = scored[0];
      const sure = best.score >= 4 && (scored.length === 1 || scored[1].score < best.score);
      used.add(best.d.id);
      if (best.d.doc.paid) best.why.push('مُرحّلة كمدفوعة — ربط فقط بلا قيد جديد');
      out.push({ txId: t.id, docId: best.d.id, score: best.score, sure, why: best.why, party: best.d.doc.party?.name, invoice: best.d.doc.invoice_number, gross: best.d.doc.totals.gross });
    }
    return out;
  }

  _locked(db, date) {
    if (get(db, 'SELECT period FROM locked_periods WHERE period=?', [String(date).slice(0, 7)])) throw new Error(`الفترة ${String(date).slice(0, 7)} مقفلة`);
  }

  _voucher(db, date, desc, lines) {
    const number = get(db, 'SELECT COALESCE(MAX(number),0)+1 n FROM vouchers').n;
    const vid = run(db, 'INSERT INTO vouchers(number,date,description) VALUES(?,?,?)', [number, date, desc]);
    for (const l of lines) run(db, 'INSERT INTO lines(voucher_id,account,debit,credit,description) VALUES(?,?,?,?,?)', [vid, l.account, l.debit || 0, l.credit || 0, desc]);
    return vid;
  }

  // تأكيد مطابقة: قيد سداد (ذمم ← بنك)
  confirm(clientId, txId, docId) {
    const db = this.store.client(clientId);
    const t = get(db, "SELECT * FROM bank_transactions WHERE id=? AND status='open'", [txId]);
    const d = get(db, "SELECT * FROM documents WHERE id=? AND status='approved' AND paid_voucher_id IS NULL", [docId]);
    if (!t || !d) throw new Error('الحركة أو الفاتورة لم تعد مفتوحة');
    const doc = JSON.parse(d.final_json);
    if (cents(doc.totals.gross) !== Math.abs(cents(t.amount))) throw new Error('المبلغ غير مطابق');
    if ((t.amount > 0) !== (doc.doc_type === 'sales')) throw new Error('اتجاه الحركة لا يناسب نوع الفاتورة');
    if (doc.paid) {
      // الفاتورة رُحّلت أصلاً على البنك: ربط فقط
      return this.store.withClient(clientId, (db) => {
        run(db, "UPDATE bank_transactions SET status='matched', document_id=?, voucher_id=? WHERE id=?", [docId, d.voucher_id, txId]);
        run(db, 'UPDATE documents SET paid_voucher_id=? WHERE id=?', [d.voucher_id, docId]);
        run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('bank_link','bank',?,?)", [txId, JSON.stringify({ docId })]);
        return d.voucher_id;
      });
    }
    this._locked(db, t.date);
    const amt = Math.abs(t.amount);
    const desc = `${t.amount > 0 ? 'تحصيل' : 'سداد'}: ${doc.party?.name || ''} ${doc.invoice_number || ''}`.trim();
    return this.store.withClient(clientId, (db) => {
      const lines = t.amount > 0
        ? [{ account: SYS.bank, debit: amt }, { account: SYS.receivables, credit: amt }]
        : [{ account: SYS.payables, debit: amt }, { account: SYS.bank, credit: amt }];
      const vid = this._voucher(db, t.date, desc, lines);
      run(db, "UPDATE bank_transactions SET status='matched', document_id=?, voucher_id=? WHERE id=?", [docId, vid, txId]);
      run(db, 'UPDATE documents SET paid_voucher_id=? WHERE id=?', [vid, docId]);
      run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('bank_match','bank',?,?)", [txId, JSON.stringify({ docId, voucher: vid })]);
      return vid;
    });
  }

  // ترحيل حركة بلا فاتورة مباشرة إلى حساب (مصاريف بنكية، مسحوبات...)
  postDirect(clientId, txId, account, note) {
    const db = this.store.client(clientId);
    const t = get(db, "SELECT * FROM bank_transactions WHERE id=? AND status='open'", [txId]);
    if (!t) throw new Error('الحركة لم تعد مفتوحة');
    if (!get(db, 'SELECT number FROM accounts WHERE number=?', [account])) throw new Error('الحساب غير موجود');
    this._locked(db, t.date);
    const amt = Math.abs(t.amount);
    const desc = `${t.counterparty || 'بنك'} ${note || t.message || ''}`.trim().slice(0, 120);
    return this.store.withClient(clientId, (db) => {
      const lines = t.amount > 0 ? [{ account: SYS.bank, debit: amt }, { account, credit: amt }] : [{ account, debit: amt }, { account: SYS.bank, credit: amt }];
      const vid = this._voucher(db, t.date, desc, lines);
      run(db, "UPDATE bank_transactions SET status='posted', voucher_id=?, note=? WHERE id=?", [vid, note || null, txId]);
      run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('bank_post_direct','bank',?,?)", [txId, JSON.stringify({ account, note })]);
      return vid;
    });
  }

  ignore(clientId, txId, note) {
    if (!note) throw new Error('اكتب سبب التجاهل');
    this.store.withClient(clientId, (db) => {
      run(db, "UPDATE bank_transactions SET status='ignored', note=? WHERE id=? AND status='open'", [note, txId]);
      run(db, "INSERT INTO audit(action,entity,entity_id,after_json) VALUES('bank_ignore','bank',?,?)", [txId, JSON.stringify({ note })]);
    });
  }
}

module.exports = { Bank, parseCsv, parseCamt, parseStatement, parseAmount, parseDate, normRef };
