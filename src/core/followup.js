// المتابعة: الأوراق الناقصة، رسائل المطالبة، ومواعيد إقرار ALV
const { all, get, run } = require('./store');
const { partyKey } = require('./intake');

const iso = (d) => d.toISOString().slice(0, 10);
const ym = (d) => iso(d).slice(0, 7);
const addMonths = (y, m, n) => { const d = new Date(Date.UTC(y, m - 1 + n, 1)); return [d.getUTCFullYear(), d.getUTCMonth() + 1]; };
const fmt = (n) => Number(n).toLocaleString('fi-FI', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ===== العطل الفنلندية لتأجيل الموعد إلى أول يوم عمل =====
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, month - 1, day));
}
function holidays(y) {
  const e = easter(y);
  const off = (n) => iso(new Date(e.getTime() + n * 864e5));
  const set = new Set([`${y}-01-01`, `${y}-01-06`, `${y}-05-01`, `${y}-12-06`, `${y}-12-24`, `${y}-12-25`, `${y}-12-26`, off(-2), off(1), off(39)]);
  for (let d = 19; d <= 25; d++) { const dt = new Date(Date.UTC(y, 5, d)); if (dt.getUTCDay() === 5) set.add(iso(dt)); } // عشية منتصف الصيف
  return set;
}
function nextBusinessDay(dateStr) {
  let d = new Date(dateStr + 'T00:00:00Z');
  for (;;) {
    const w = d.getUTCDay();
    if (w !== 0 && w !== 6 && !holidays(d.getUTCFullYear()).has(iso(d))) return iso(d);
    d = new Date(d.getTime() + 864e5);
  }
}

// ===== مواعيد ALV: الشهرية والربعية يوم 12 من الشهر الثاني بعد الفترة، والسنوية نهاية فبراير =====
function vatPeriods(vatPeriod, today = new Date()) {
  const y = today.getUTCFullYear(), m = today.getUTCMonth() + 1;
  const out = [];
  if (vatPeriod === 'year') {
    for (const yy of [y - 1, y]) {
      const feb = new Date(Date.UTC(yy + 1, 2, 0));
      out.push({ label: String(yy), months: Array.from({ length: 12 }, (_, i) => `${yy}-${String(i + 1).padStart(2, '0')}`), due: nextBusinessDay(iso(feb)) });
    }
  } else if (vatPeriod === 'quarter') {
    const q = Math.floor((m - 1) / 3);
    for (let k = -2; k <= 0; k++) {
      const [qy, qm] = addMonths(y, q * 3 + 1, k * 3);
      const months = [0, 1, 2].map((i) => { const [a, b] = addMonths(qy, qm, i); return `${a}-${String(b).padStart(2, '0')}`; });
      const [dy, dm] = addMonths(qy, qm, 4);
      out.push({ label: `Q${Math.floor((qm - 1) / 3) + 1}/${qy}`, months, due: nextBusinessDay(`${dy}-${String(dm).padStart(2, '0')}-12`) });
    }
  } else {
    for (let k = -3; k <= 0; k++) {
      const [py, pm] = addMonths(y, m, k);
      const [dy, dm] = addMonths(py, pm, 2);
      const p = `${py}-${String(pm).padStart(2, '0')}`;
      out.push({ label: p, months: [p], due: nextBusinessDay(`${dy}-${String(dm).padStart(2, '0')}-12`) });
    }
  }
  return out;
}

function taxCalendar(store, today = new Date()) {
  const t = iso(today);
  const out = [];
  for (const c of store.listClients()) {
    const db = store.client(c.id);
    const locked = new Set(all(db, 'SELECT period FROM locked_periods').map((r) => r.period));
    for (const p of vatPeriods(c.vat_period, today)) {
      const periodEnded = p.months[p.months.length - 1] < t.slice(0, 7);
      if (!periodEnded) continue;
      if (c.created_at && p.due < String(c.created_at).slice(0, 10)) continue; // مواعيد قبل إضافة العميل
      const filed = p.months.every((mm) => locked.has(mm));
      const days = Math.round((Date.parse(p.due) - Date.parse(t)) / 864e5);
      if (filed && days < 0) continue;
      out.push({ clientId: c.id, client: c.name, color: c.color, period: p.label, due: p.due, days, filed, status: filed ? 'filed' : days < 0 ? 'overdue' : days <= 7 ? 'soon' : 'upcoming' });
    }
  }
  return out.sort((a, b) => a.due.localeCompare(b.due));
}

// ===== الأوراق الناقصة =====
function missingDocs(store, clientId, today = new Date()) {
  const c = store.getClient(clientId);
  const db = store.client(clientId);
  const t = iso(today);
  const [ty, tm] = addMonths(today.getUTCFullYear(), today.getUTCMonth() + 1, -1);
  const target = `${ty}-${String(tm).padStart(2, '0')}`; // الشهر المطلوب أوراقه
  const deadline = `${t.slice(0, 7)}-${String(Math.min(28, c.doc_deadline_day || 5)).padStart(2, '0')}`;
  const overdue = t > deadline;
  const items = [];

  const docs = all(db, "SELECT id, doc_type, status, received_at, final_json, extracted_json FROM documents WHERE status IN ('review','approved')")
    .map((d) => ({ ...d, doc: JSON.parse(d.final_json || d.extracted_json || 'null') }))
    .filter((d) => d.doc);
  const monthOf = (d) => String(d.doc.invoice_date || d.received_at || '').slice(0, 7);

  // 1) لا شيء وصل للشهر المطلوب
  if (!docs.some((d) => monthOf(d) === target)) items.push({ kind: 'none', key: `none:${target}`, text_ar: `لم يصل أي مستند لشهر ${target}`, text_fi: `Kuukaudelta ${target} ei ole toimitettu yhtään tositetta`, text_en: `No documents received for ${target}` });

  // 2) مورّدون متكررون غابت فاتورتهم هذا الشهر
  const prev = [1, 2, 3].map((n) => { const [a, b] = addMonths(ty, tm, -n); return `${a}-${String(b).padStart(2, '0')}`; });
  const byVendor = {};
  for (const d of docs) {
    if (d.doc.doc_type === 'sales') continue;
    const k = partyKey(d.doc.party);
    if (!k) continue;
    (byVendor[k] ||= { name: d.doc.party.name, months: new Set() }).months.add(monthOf(d));
  }
  for (const [k, v] of Object.entries(byVendor)) {
    const hits = prev.filter((p) => v.months.has(p)).length;
    if (hits >= 2 && !v.months.has(target)) items.push({ kind: 'recurring', key: `rec:${k}:${target}`, vendor: v.name, text_ar: `فاتورة ${v.name} لشهر ${target} (تصل كل شهر عادةً)`, text_fi: `${v.name}: lasku kuukaudelta ${target} (tulee yleensä kuukausittain)`, text_en: `${v.name}: invoice for ${target} (usually monthly)` });
  }

  // 3) فجوات في أرقام فواتير المبيعات (آخر 12 شهراً)
  const since = `${ty - 1}-${String(tm).padStart(2, '0')}`;
  const nums = docs.filter((d) => d.doc.doc_type === 'sales' && monthOf(d) >= since && /^\d+$/.test(String(d.doc.invoice_number || '')))
    .map((d) => Number(d.doc.invoice_number)).sort((a, b) => a - b);
  if (nums.length >= 2 && nums[nums.length - 1] - nums[0] < 500) {
    const have = new Set(nums);
    const gaps = [];
    for (let n = nums[0]; n <= nums[nums.length - 1] && gaps.length < 30; n++) if (!have.has(n)) gaps.push(n);
    if (gaps.length) items.push({ kind: 'gap', key: `gap:${gaps.join(',')}`, numbers: gaps, text_ar: `فواتير مبيعات مفقودة بالأرقام: ${gaps.join('، ')}`, text_fi: `Puuttuvat myyntilaskut numeroilla: ${gaps.join(', ')}`, text_en: `Missing sales invoices numbered: ${gaps.join(', ')}` });
  }

  // 4) حركات بنكية بلا مستند
  for (const b of all(db, "SELECT * FROM bank_transactions WHERE status='open' AND date<=? ORDER BY date", [iso(new Date(today.getTime() - 3 * 864e5))])) {
    const who = b.counterparty || b.message || '';
    items.push(b.amount < 0
      ? { kind: 'bank_out', key: `bank:${b.id}`, txId: b.id, text_ar: `دفعة ${fmt(-b.amount)} € إلى ${who} بتاريخ ${b.date} بلا فاتورة`, text_fi: `Maksu ${fmt(-b.amount)} € saajalle ${who} ${b.date}: tosite puuttuu`, text_en: `Payment of ${fmt(-b.amount)} € to ${who} on ${b.date}: receipt missing` }
      : { kind: 'bank_in', key: `bank:${b.id}`, txId: b.id, text_ar: `مبلغ مستلم ${fmt(b.amount)} € من ${who} بتاريخ ${b.date} بلا فاتورة مبيعات`, text_fi: `Saapunut maksu ${fmt(b.amount)} € maksajalta ${who} ${b.date}: myyntilasku puuttuu`, text_en: `Received ${fmt(b.amount)} € from ${who} on ${b.date}: sales invoice missing` });
  }

  const chases = all(db, 'SELECT * FROM chase_log WHERE target_month=? ORDER BY id DESC', [target]);
  return { clientId, client: c.name, target, deadline, overdue, items, chases, lastChase: chases[0]?.ts || null };
}

// ===== رسالة المطالبة بلغة العميل، وتشتد النبرة مع تكرار التذكير =====
function draftChase(store, clientId, info, level) {
  const c = store.getClient(clientId);
  const lang = c.language || 'fi';
  const firm = level >= 3, second = level === 2;
  const list = info.items.map((i) => '- ' + (i[`text_${lang}`] || i.text_fi)).join('\n');
  const name = c.contact_name || c.name;
  const sig = store.getSetting('email_config') ? (JSON.parse(store.getSetting('email_config')).from_name || '') : '';
  const T = {
    ar: {
      subject: `${firm ? 'عاجل: ' : second ? 'تذكير: ' : ''}أوراق ناقصة لشهر ${info.target} — ${c.name}`,
      body: `مرحباً ${name}،\n\n${firm ? 'ما زلنا ننتظر الأوراق التالية، ونحتاجها خلال يومين لتقديم إقرار ضريبة القيمة المضافة في موعده:' : second ? 'نذكّركم بأننا ما زلنا ننتظر الأوراق التالية:' : 'لإكمال حسابات الشهر نحتاج الأوراق التالية:'}\n\n${list}\n\nيمكنكم إرسالها بالرد على هذه الرسالة.\n\nمع التحية،\n${sig}`,
    },
    fi: {
      subject: `${firm ? 'Kiireellinen: ' : second ? 'Muistutus: ' : ''}puuttuvat tositteet ${info.target} — ${c.name}`,
      body: `Hei ${name},\n\n${firm ? 'Odotamme edelleen alla olevia tositteita. Tarvitsemme ne kahden päivän kuluessa, jotta arvonlisäveroilmoitus ehtii määräaikaan:' : second ? 'Muistutamme, että odotamme vielä seuraavia tositteita:' : 'Kuukauden kirjanpidon valmistumiseksi tarvitsemme seuraavat tositteet:'}\n\n${list}\n\nVoit lähettää ne vastaamalla tähän viestiin.\n\nYstävällisin terveisin,\n${sig}`,
    },
    en: {
      subject: `${firm ? 'Urgent: ' : second ? 'Reminder: ' : ''}missing documents for ${info.target} — ${c.name}`,
      body: `Hello ${name},\n\n${firm ? 'We are still waiting for the documents below and need them within two days to file the VAT return on time:' : second ? 'A reminder that we are still waiting for these documents:' : 'To complete the bookkeeping for the month we need the following documents:'}\n\n${list}\n\nYou can send them by replying to this email.\n\nBest regards,\n${sig}`,
    },
  }[lang];
  const to = String(c.emails || '').split(/[,;\s]+/).filter((e) => e && !e.startsWith('@')).join(', ');
  return { to, subject: T.subject, body: T.body.trim(), level };
}

function logChase(store, clientId, info, msg, auto = false) {
  store.withClient(clientId, (db) => {
    run(db, 'INSERT INTO chase_log(target_month,level,to_addr,subject,body,items_json,auto) VALUES(?,?,?,?,?,?,?)',
      [info.target, msg.level, msg.to, msg.subject, msg.body, JSON.stringify(info.items.map((i) => i.key)), auto ? 1 : 0]);
    run(db, "INSERT INTO audit(action,entity,after_json) VALUES('chase_sent','client',?)", [JSON.stringify({ to: msg.to, level: msg.level, auto })]);
  });
}

// المطالبة التلقائية: بعد الموعد، كل 3 أيام، ثلاث مرات كحد أقصى
function autoChaseDue(info, today = new Date()) {
  if (!info.overdue || !info.items.length) return false;
  if (info.chases.length >= 3) return false;
  if (!info.lastChase) return true;
  return (today.getTime() - Date.parse(info.lastChase.replace(' ', 'T') + 'Z')) / 864e5 >= 3;
}

module.exports = { missingDocs, draftChase, logChase, autoChaseDue, taxCalendar, vatPeriods, nextBusinessDay };
