// القوائم السنوية (Tilinpäätös) بقالب الشركات الصغيرة الفنلندي، مع عمود السنة السابقة
const { all, get, run } = require('./store');

const c = (n) => Math.round((Number(n) || 0) * 100);
const e = (n) => Math.round(n) / 100 || 0; // بلا -0
const inR = (num, lo, hi) => { const n = Number(num); return n >= lo && n <= hi; };

// تجميع أرصدة الحسابات حسب نطاق الأرقام
function balances(db, from, to) {
  const rows = all(db, `SELECT a.number, a.type, COALESCE(SUM(l.debit),0) d, COALESCE(SUM(l.credit),0) k
    FROM accounts a JOIN lines l ON l.account=a.number JOIN vouchers v ON v.id=l.voucher_id
    WHERE v.date>=? AND v.date<=? GROUP BY a.number`, [from, to]);
  return rows.map((r) => ({ number: r.number, type: r.type, dc: c(r.d) - c(r.k) })); // مدين - دائن بالسنتات
}
const sum = (rows, lo, hi) => rows.filter((r) => inR(r.number, lo, hi)).reduce((s, r) => s + r.dc, 0);

// حساب الأرباح والخسائر (kululajikohtainen) — الإيرادات موجبة والمصروفات سالبة
function incomeLines(rows) {
  const L = (lo, hi) => -sum(rows, lo, hi); // الإيراد دائن ← موجب، المصروف مدين ← سالب
  const revenue = L(3000, 3899);
  const otherIncome = L(3900, 3999);
  const materials = L(4000, 4999);
  const personnel = L(5000, 6499);
  const depreciation = L(6500, 6999);
  const otherExp = L(7000, 8399);
  const operating = revenue + otherIncome + materials + personnel + depreciation + otherExp;
  const financial = L(8400, 8999);
  const beforeTax = operating + financial;
  const taxes = L(9000, 9999);
  const result = beforeTax + taxes;
  return [
    { key: 'revenue', fi: 'LIIKEVAIHTO', ar: 'صافي المبيعات', v: revenue, bold: true },
    { key: 'otherIncome', fi: 'Liiketoiminnan muut tuotot', ar: 'إيرادات تشغيلية أخرى', v: otherIncome },
    { key: 'materials', fi: 'Materiaalit ja palvelut', ar: 'المواد والخدمات', v: materials },
    { key: 'personnel', fi: 'Henkilöstökulut', ar: 'تكاليف الموظفين', v: personnel },
    { key: 'depreciation', fi: 'Poistot ja arvonalentumiset', ar: 'الإهلاك وانخفاض القيمة', v: depreciation },
    { key: 'otherExp', fi: 'Liiketoiminnan muut kulut', ar: 'مصروفات تشغيلية أخرى', v: otherExp },
    { key: 'operating', fi: 'LIIKEVOITTO (-TAPPIO)', ar: 'الربح التشغيلي', v: operating, bold: true },
    { key: 'financial', fi: 'Rahoitustuotot ja -kulut', ar: 'الإيرادات والمصروفات المالية', v: financial },
    { key: 'beforeTax', fi: 'VOITTO (TAPPIO) ENNEN TILINPÄÄTÖSSIIRTOJA JA VEROJA', ar: 'الربح قبل الضرائب', v: beforeTax, bold: true },
    { key: 'taxes', fi: 'Tuloverot', ar: 'ضريبة الدخل', v: taxes },
    { key: 'result', fi: 'TILIKAUDEN VOITTO (TAPPIO)', ar: 'ربح (خسارة) السنة المالية', v: result, bold: true, total: true },
  ];
}

// الميزانية: أرباح السنوات السابقة تُحسب ولا تحتاج قيود إقفال
function balanceLines(db, yearStart, asOf) {
  const bal = balances(db, '0000-01-01', asOf);
  const prior = -balances(db, '0000-01-01', dayBefore(yearStart)).filter((r) => r.type === 'revenue' || r.type === 'expense').reduce((s, r) => s + r.dc, 0);
  const current = -balances(db, yearStart, asOf).filter((r) => r.type === 'revenue' || r.type === 'expense').reduce((s, r) => s + r.dc, 0);
  const A = (lo, hi) => sum(bal, lo, hi); // الأصول: مدين موجب
  const P = (lo, hi) => -sum(bal, lo, hi); // الخصوم والحقوق: دائن موجب
  const intangible = A(1000, 1049), tangible = A(1050, 1499), inventory = A(1500, 1699), receivables = A(1700, 1899), cash = A(1900, 1999);
  const fixed = intangible + tangible, currentA = inventory + receivables + cash, totalA = fixed + currentA;
  const capital = P(2000, 2249), drawings = P(2250, 2299), retained = P(2300, 2399) + prior;
  const equity = capital + drawings + retained + current;
  const loans = P(2400, 2799), payables = P(2800, 2899), otherLiab = P(2900, 2949), accruals = P(2950, 2999);
  const liab = loans + payables + otherLiab + accruals;
  return {
    assets: [
      { fi: 'PYSYVÄT VASTAAVAT', ar: 'الأصول الثابتة', v: fixed, bold: true },
      { fi: 'Aineettomat hyödykkeet', ar: 'أصول غير ملموسة', v: intangible, indent: true },
      { fi: 'Aineelliset hyödykkeet', ar: 'أصول ملموسة', v: tangible, indent: true },
      { fi: 'VAIHTUVAT VASTAAVAT', ar: 'الأصول المتداولة', v: currentA, bold: true },
      { fi: 'Vaihto-omaisuus', ar: 'المخزون', v: inventory, indent: true },
      { fi: 'Saamiset', ar: 'الذمم المدينة', v: receivables, indent: true },
      { fi: 'Rahat ja pankkisaamiset', ar: 'النقد والبنوك', v: cash, indent: true },
      { fi: 'VASTAAVAA YHTEENSÄ', ar: 'مجموع الأصول', v: totalA, bold: true, total: true },
    ],
    liabilities: [
      { fi: 'OMA PÄÄOMA', ar: 'حقوق الملكية', v: equity, bold: true },
      { fi: 'Osake- tai muu pääoma', ar: 'رأس المال', v: capital, indent: true },
      { fi: 'Yksityisotot ja -sijoitukset', ar: 'المسحوبات والإيداعات الشخصية', v: drawings, indent: true, hideZero: true },
      { fi: 'Edellisten tilikausien voitto (tappio)', ar: 'أرباح (خسائر) السنوات السابقة', v: retained, indent: true },
      { fi: 'Tilikauden voitto (tappio)', ar: 'ربح (خسارة) السنة', v: current, indent: true },
      { fi: 'VIERAS PÄÄOMA', ar: 'الالتزامات', v: liab, bold: true },
      { fi: 'Lainat rahoituslaitoksilta', ar: 'قروض', v: loans, indent: true, hideZero: true },
      { fi: 'Ostovelat', ar: 'ذمم الموردين', v: payables, indent: true },
      { fi: 'Muut velat', ar: 'التزامات أخرى (ضرائب)', v: otherLiab, indent: true },
      { fi: 'Siirtovelat', ar: 'مستحقات', v: accruals, indent: true },
      { fi: 'VASTATTAVAA YHTEENSÄ', ar: 'مجموع الخصوم وحقوق الملكية', v: equity + liab, bold: true, total: true },
    ],
    totalA, totalP: equity + liab, balanced: totalA === equity + liab,
  };
}

function dayBefore(d) {
  const t = new Date(d + 'T00:00:00Z');
  return new Date(t.getTime() - 864e5).toISOString().slice(0, 10);
}

// القوائم لسنة مالية (تقويمية) مع السنة السابقة للمقارنة
function annual(store, clientId, year) {
  const y = Number(year);
  const db = store.client(clientId);
  const cur = { from: `${y}-01-01`, to: `${y}-12-31` }, prev = { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
  const isCur = incomeLines(balances(db, cur.from, cur.to));
  const isPrev = incomeLines(balances(db, prev.from, prev.to));
  const bsCur = balanceLines(db, cur.from, cur.to);
  const bsPrev = balanceLines(db, prev.from, prev.to);
  const merge = (a, b) => a.map((r, i) => ({ ...r, v: e(r.v), prev: e(b[i].v) }));
  const hasPrev = get(db, 'SELECT COUNT(*) n FROM vouchers WHERE date>=? AND date<=?', [prev.from, prev.to]).n > 0;
  const months = Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`);
  const locked = new Set(all(db, 'SELECT period FROM locked_periods').map((r) => r.period));
  // أرصدة الحسابات لتفصيل الميزانية (tase-erittelyt)
  const spec = all(db, `SELECT a.number, a.name_fi, a.name_ar, a.type, COALESCE(SUM(l.debit),0)-COALESCE(SUM(l.credit),0) bal
    FROM accounts a JOIN lines l ON l.account=a.number JOIN vouchers v ON v.id=l.voucher_id
    WHERE v.date<=? AND a.type IN ('asset','liability','equity') GROUP BY a.number HAVING ABS(bal)>0.004 ORDER BY a.number`, [cur.to])
    .map((r) => ({ ...r, bal: e(r.type === 'asset' ? c(r.bal) : -c(r.bal)) }));
  return {
    year: y, period: cur, hasPrev,
    income: merge(isCur, isPrev),
    assets: merge(bsCur.assets, bsPrev.assets),
    liabilities: merge(bsCur.liabilities, bsPrev.liabilities),
    balanced: bsCur.balanced,
    openMonths: months.filter((m) => !locked.has(m)),
    spec,
    vouchers: get(db, 'SELECT COUNT(*) n, MIN(number) a, MAX(number) b FROM vouchers WHERE date>=? AND date<=?', [cur.from, cur.to]),
  };
}

// إقفال السنة: قفل الأشهر الاثني عشر + تسجيل الإقفال
function closeYear(store, clientId, year) {
  const y = String(year);
  const db = store.client(clientId);
  db.exec("CREATE TABLE IF NOT EXISTS closed_years (year TEXT PRIMARY KEY, closed_at TEXT DEFAULT (datetime('now')), result REAL)");
  if (get(db, 'SELECT year FROM closed_years WHERE year=?', [y])) throw new Error(`السنة ${y} مقفلة مسبقاً`);
  const a = annual(store, clientId, y);
  if (!a.balanced) throw new Error('الميزانية غير متوازنة — لا يمكن الإقفال');
  const pending = get(db, "SELECT COUNT(*) n FROM documents WHERE status='review' AND COALESCE(json_extract(COALESCE(final_json, extracted_json),'$.invoice_date'),'') LIKE ?", [y + '%']).n;
  if (pending) throw new Error(`يوجد ${pending} مستند بانتظار المراجعة لسنة ${y}`);
  store.withClient(clientId, (db) => {
    for (let m = 1; m <= 12; m++) run(db, 'INSERT OR IGNORE INTO locked_periods(period) VALUES(?)', [`${y}-${String(m).padStart(2, '0')}`]);
    run(db, 'INSERT INTO closed_years(year,result) VALUES(?,?)', [y, a.income.find((r) => r.key === 'result').v]);
    run(db, "INSERT INTO audit(action,entity,after_json) VALUES('close_year','year',?)", [JSON.stringify({ year: y })]);
  });
  return a;
}

function closedYears(store, clientId) {
  const db = store.client(clientId);
  db.exec("CREATE TABLE IF NOT EXISTS closed_years (year TEXT PRIMARY KEY, closed_at TEXT DEFAULT (datetime('now')), result REAL)");
  return all(db, 'SELECT * FROM closed_years ORDER BY year DESC');
}

// ===== مستند القوائم السنوية بالفنلندية (للطباعة PDF) =====
const fmt = (n) => (n === 0 ? '0,00' : Number(n).toLocaleString('fi-FI', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const h = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

function tilinpaatosHtml(client, a, extra = {}) {
  const y = a.year;
  const fiDate = (d) => { const [yy, mm, dd] = d.split('-'); return `${Number(dd)}.${Number(mm)}.${yy}`; };
  const table = (rows) => `<table><tr><th></th><th>${fiDate(a.period.from)}–${fiDate(a.period.to)}</th>${a.hasPrev ? `<th>${fiDate(`${y - 1}-01-01`)}–${fiDate(`${y - 1}-12-31`)}</th>` : ''}</tr>
    ${rows.filter((r) => !(r.hideZero && !r.v && !r.prev)).map((r) => `<tr class="${r.bold ? 'b' : ''} ${r.total ? 't' : ''}"><td class="${r.indent ? 'i' : ''}">${h(r.fi)}</td><td class="n">${fmt(r.v)}</td>${a.hasPrev ? `<td class="n">${fmt(r.prev)}</td>` : ''}</tr>`).join('')}</table>`;
  const staff = extra.staff != null && extra.staff !== '' ? `Yhtiön palveluksessa oli tilikauden aikana keskimäärin ${h(extra.staff)} henkilöä.` : 'Yhtiöllä ei ollut tilikauden aikana palkattua henkilöstöä.';
  return `<!DOCTYPE html><html lang="fi"><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 22mm 20mm; }
    body { font-family: Arial, Helvetica, sans-serif; font-size: 10.5pt; color: #111; }
    h1 { font-size: 22pt; margin: 0 0 6mm; } h2 { font-size: 13pt; margin: 0 0 5mm; border-bottom: 1px solid #333; padding-bottom: 2mm; }
    .cover { height: 230mm; display: flex; flex-direction: column; justify-content: center; } .cover p { margin: 2mm 0; font-size: 12pt; }
    .page { page-break-before: always; } table { width: 100%; border-collapse: collapse; margin-bottom: 6mm; }
    th { text-align: right; font-size: 9pt; color: #444; border-bottom: 1px solid #999; padding: 2mm 1mm; } th:first-child { text-align: left; }
    td { padding: 1.4mm 1mm; } td.n { text-align: right; white-space: nowrap; width: 32mm; } td.i { padding-left: 7mm; }
    tr.b td { font-weight: bold; } tr.t td { border-top: 1px solid #333; border-bottom: 3px double #333; }
    .small { font-size: 9pt; color: #444; } .sig { margin-top: 18mm; display: flex; gap: 20mm; } .sig div { border-top: 1px solid #333; width: 65mm; padding-top: 2mm; }
  </style></head><body>
  <div class="cover"><h1>TILINPÄÄTÖS</h1><p><b>${h(client.name)}</b></p><p>Y-tunnus ${h(client.y_tunnus || '')}</p><p>Tilikausi ${fiDate(a.period.from)}–${fiDate(a.period.to)}</p>
    <p class="small" style="margin-top:20mm">Tämä tilinpäätös on säilytettävä vähintään 10 vuotta tilikauden päättymisestä.</p></div>
  <div class="page"><h2>Tuloslaskelma</h2>${table(a.income)}</div>
  <div class="page"><h2>Tase — Vastaavaa</h2>${table(a.assets)}<h2>Tase — Vastattavaa</h2>${table(a.liabilities)}</div>
  <div class="page"><h2>Liitetiedot</h2>
    <p><b>Tilinpäätöksen laatimisperiaatteet</b><br>Tilinpäätös on laadittu pien- ja mikroyrityksen tilinpäätöksessä esitettävistä tiedoista annetun valtioneuvoston asetuksen (1753/2015) säännöksiä noudattaen.</p>
    <p><b>Pysyvien vastaavien arvostus</b><br>Pysyvät vastaavat on merkitty taseeseen hankintamenoon vähennettynä suunnitelman mukaisilla poistoilla.</p>
    <p><b>Henkilöstö</b><br>${staff}</p>
    ${extra.notes ? `<p><b>Muut liitetiedot</b><br>${h(extra.notes).replace(/\n/g, '<br>')}</p>` : ''}
    <h2 style="margin-top:10mm">Luettelo kirjanpidoista ja tositelajeista</h2>
    <p>Päiväkirja ja pääkirja sähköisessä muodossa (Kirjuri Pro). Tositteet ${a.vouchers.n ? `nro ${a.vouchers.a}–${a.vouchers.b}` : '—'}.<br>
    Tositelajit: ostolaskut, myyntilaskut, pankkitositteet, muistiotositteet.</p>
  </div>
  <div class="page"><h2>Tilinpäätöksen allekirjoitus</h2>
    <p>${h(extra.place || '')} ____ / ____ ${Number(y) + 1}</p>
    <div class="sig"><div>${h(extra.signer1 || 'Hallituksen jäsen / Yrittäjä')}</div><div>${h(extra.signer2 || '')}</div></div>
  </div>
  <div class="page"><h2>Tase-erittelyt ${fiDate(a.period.to)}</h2><p class="small">Tase-erittelyt eivät ole julkisia, ja ne säilytetään tasekirjan yhteydessä.</p>
    <table><tr><th>Tili</th><th>Saldo</th></tr>${a.spec.map((r) => `<tr><td>${h(r.number)} ${h(r.name_fi)}</td><td class="n">${fmt(r.bal)}</td></tr>`).join('')}</table></div>
  </body></html>`;
}

module.exports = { annual, closeYear, closedYears, tilinpaatosHtml, incomeLines, balanceLines };
