// Kirjuri Pro — الواجهة
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Number(n || 0).toLocaleString('fi-FI', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => today().slice(0, 8) + '01';
const prevMonth = () => { const d = new Date(); const s = new Date(Date.UTC(d.getFullYear(), d.getMonth() - 1, 1)); const e = new Date(Date.UTC(d.getFullYear(), d.getMonth(), 0)); return [s.toISOString().slice(0, 10), e.toISOString().slice(0, 10)]; };
const monthEnd = () => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth() + 1, 0)).toISOString().slice(0, 10); };

const DOC_TYPES = { purchase: 'مشتريات', expense: 'مصروف', sales: 'مبيعات' };
const STATUS = { review: 'بانتظار المراجعة', approved: 'مُرحّل', rejected: 'مرفوض' };
const ACC_TYPES = { asset: 'أصول', liability: 'خصوم', equity: 'حقوق ملكية', revenue: 'إيرادات', expense: 'مصروفات' };
const LEGAL = ['Oy', 'Tmi', 'Ky', 'Ay', 'Osk', 'ry'];
const PERIODS = { month: 'شهرية', quarter: 'ربع سنوية', year: 'سنوية' };
const LANGS = { fi: 'الفنلندية', ar: 'العربية', en: 'الإنجليزية' };
const DUE = { overdue: ['rejected', 'متأخر'], soon: ['review', 'خلال أسبوع'], upcoming: ['', 'قادم'], filed: ['approved', 'مُقدّم'] };
const TX = { open: ['review', 'مفتوحة'], matched: ['approved', 'مطابقة'], posted: ['approved', 'مُرحّلة'], ignored: ['', 'متجاهلة'] };

const S = { clients: [], view: 'dashboard', clientId: null, tab: 'review', docId: null, accounts: {}, dirty: false };

async function api(name, ...args) {
  const r = await window.kj.call(name, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (bad ? ' bad' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), bad ? 6000 : 3000);
}
const fail = (e) => toast(e.message || String(e), true);

// نافذة نموذج عامة ترجع القيم أو null
function ask({ title, fields = [], ok = 'حفظ', danger = false, html = '' }) {
  return new Promise((resolve) => {
    const m = $('#modal');
    const box = $('.modal-box', m);
    box.innerHTML = `<h2>${esc(title)}</h2>${html}` + fields.map((f) => {
      const id = 'f_' + f.name;
      let input;
      if (f.type === 'select') input = `<select id="${id}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(f.value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
      else if (f.type === 'textarea') input = `<textarea id="${id}" rows="3" dir="auto">${esc(f.value || '')}</textarea>`;
      else if (f.type === 'checkbox') return `<div class="field check"><input type="checkbox" id="${id}" ${f.value ? 'checked' : ''}><label for="${id}" style="margin:0">${esc(f.label)}</label></div>`;
      else input = `<input id="${id}" dir="auto" type="${f.type || 'text'}" value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder || '')}">`;
      return `<div class="field"><label for="${id}">${esc(f.label)}</label>${input}</div>`;
    }).join('') + `<div class="btns"><button id="m_ok" class="${danger ? 'bad' : ''}">${esc(ok)}</button><button id="m_cancel" class="ghost">إلغاء</button></div>`;
    m.classList.remove('hidden');
    const first = $('input,select,textarea', box);
    if (first) first.focus();
    const close = (v) => { m.classList.add('hidden'); resolve(v); };
    $('#m_cancel', box).onclick = () => close(null);
    $('#m_ok', box).onclick = () => {
      const v = {};
      for (const f of fields) { const el = $('#f_' + f.name, box); v[f.name] = f.type === 'checkbox' ? el.checked : el.value; }
      close(v);
    };
    box.onkeydown = (e) => { if (e.key === 'Escape') close(null); if (e.key === 'Enter' && e.target.tagName === 'INPUT') $('#m_ok', box).click(); };
  });
}

// ===== الدخول =====
const accName = (o) => (KJ_I18N.lang() === 'fi' ? (o.name_fi || o.name_ar || '') : (o.name_ar || ''));

async function boot() {
  const st = await api('app:state');
  if (st.unlocked) return showApp();
  const a = $('#auth');
  a.classList.remove('hidden');
  $('#app').classList.add('hidden');
  const al = $('#authLang'); al.classList.remove('hidden'); al.onclick = () => KJ_I18N.set(KJ_I18N.lang() === 'fi' ? 'ar' : 'fi');
  const multi = st.setup && st.users > 1;
  let lastUser = ''; try { lastUser = localStorage.getItem('kj_last_user') || ''; } catch (_) {}
  a.innerHTML = `<div class="auth-card">
    <h1>Kirjuri <b style="color:var(--accent)">Pro</b></h1>
    <div class="muted">${st.setup ? 'أدخل كلمة المرور لفتح الحسابات' : 'أول تشغيل: أنشئ حساب المدير. كلمة المرور تحمي كل بيانات العملاء ولا يمكن استرجاعها إن نُسيت.'}</div>
    ${multi || !st.setup ? `<div class="field"><label>اسم المستخدم</label><input id="un" dir="ltr" autocomplete="username" value="${esc(st.setup ? lastUser : 'admin')}"></div>` : ''}
    <div class="field"><label>كلمة المرور</label><input id="pw" type="password" autocomplete="current-password"></div>
    ${st.setup ? '' : '<div class="field"><label>تأكيد كلمة المرور</label><input id="pw2" type="password"></div>'}
    <div class="err" id="authErr"></div>
    <button id="authBtn">${st.setup ? 'فتح' : 'إنشاء وبدء'}</button>
    <div class="muted" style="margin-top:12px;font-size:12px">مجلد الفواتير: ${esc(st.root)}</div>
  </div>`;
  ((multi && !lastUser) || !st.setup ? $('#un') : $('#pw')).focus();
  const go = async () => {
    const pw = $('#pw').value;
    const un = $('#un') ? $('#un').value.trim() : '';
    const err = $('#authErr');
    try {
      if (st.setup) {
        if (!(await api('auth:unlock', pw, un))) { err.textContent = multi ? 'اسم المستخدم أو كلمة المرور غير صحيح' : 'كلمة المرور غير صحيحة'; return; }
      } else {
        if (pw !== $('#pw2').value) { err.textContent = 'كلمتا المرور غير متطابقتين'; return; }
        await api('auth:setup', pw, un || 'admin', un || 'admin');
      }
      try { if (un) localStorage.setItem('kj_last_user', un.toLowerCase()); } catch (_) {}
      a.classList.add('hidden');
      showApp();
    } catch (e) { err.textContent = e.message; }
  };
  $('#authBtn').onclick = go;
  a.onkeydown = (e) => { if (e.key === 'Enter') go(); };
}

const ROLE_LABEL = { admin: 'مدير', accountant: 'محاسب', viewer: 'مشاهد' };

async function showApp() {
  $('#auth').classList.add('hidden');
  $('#authLang').classList.add('hidden');
  $('#app').classList.remove('hidden');
  S.me = await api('users:me');
  api('app:updateStatus').then(showUpdate).catch(() => {});
  refreshOwnerNav();
  document.body.dataset.role = (S.me && S.me.role) || 'admin';
  const ub = $('#userBadge'); if (ub && S.me) ub.textContent = `${S.me.display || S.me.username} · ${ROLE_LABEL[S.me.role] || ''}`;
  await refreshSidebar();
  render();
  const s = await api('settings:get');
  if (!s.hasKey) toast('لم يُضبط مفتاح الذكاء الاصطناعي بعد. افتح صفحة «الذكاء الاصطناعي» لإضافته.');
}

// ===== الشريط الجانبي =====
async function refreshSidebar() {
  S.clients = await api('clients:list');
  const dash = await api('dashboard');
  const ub = $('#unBadge');
  ub.textContent = dash.unassigned;
  ub.classList.toggle('hidden', !dash.unassigned);
  $('#clientList').innerHTML = S.clients.map((c) => `<div class="client-item ${S.view === 'client' && S.clientId === c.id ? 'active' : ''}" data-client="${c.id}">
    <span class="dot" style="background:${esc(c.color)}"></span><span>${esc(c.name)}</span>${c.review ? `<span class="badge">${c.review}</span>` : ''}</div>`).join('') || '<div class="muted" style="padding:8px">لا يوجد عملاء بعد</div>';
  $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.nav === S.view));
  const lic = dash.license;
  const lb = $('#licBadge');
  if (lb && lic) {
    lb.className = 'lic-badge ' + (lic.active ? (lic.mode === 'trial' ? 'trial' : 'ok') : 'bad');
    lb.textContent = lic.mode === 'trial' ? `تجربة: ${lic.daysLeft} يوماً` : lic.mode === 'licensed' ? `مرخّص (${lic.plan})` : 'الترخيص منتهٍ';
    lb.classList.toggle('hidden', lic.mode === 'licensed' && (lic.daysLeft == null || lic.daysLeft > 30));
  }
  const chip = $('#clientChip');
  const c = currentClient();
  chip.classList.toggle('hidden', !c || S.view !== 'client');
  if (c) { chip.textContent = c.name; chip.style.background = c.color; }
}
const currentClient = () => S.clients.find((c) => c.id === S.clientId);

function go(view, extra = {}) {
  if (S.dirty && !confirm('توجد تعديلات غير محفوظة على المستند. المتابعة دون حفظ؟')) return;
  S.dirty = false;
  Object.assign(S, { view }, extra);
  refreshSidebar().then(render).catch(fail);
}

function render() {
  const main = $('#main');
  if (S.view === 'dashboard') return renderDashboard(main).catch(fail);
  if (S.view === 'unassigned') return renderUnassigned(main).catch(fail);
  if (S.view === 'email') return renderEmail(main).catch(fail);
  if (S.view === 'ai') return renderAI(main).catch(fail);
  if (S.view === 'license') return renderLicense(main).catch(fail);
  if (S.view === 'users') return renderUsers(main).catch(fail);
  if (S.view === 'owner') return renderOwner(main).catch(fail);
  if (S.view === 'client') return renderClient(main).catch(fail);
}

// ===== لوحة التحكم =====
const bar = (pct, color) => `<div class="bar"><span style="width:${Math.max(0, Math.min(100, pct || 0))}%;background:${color || 'var(--good)'}"></span></div>`;
const budgetColor = (p) => (p >= 100 ? 'var(--bad)' : p >= 75 ? 'var(--warn)' : 'var(--good)');
const usd = (n) => '$' + Number(n || 0).toFixed(n && n < 1 ? 3 : 2);

async function renderDashboard(main) {
  const d = await api('dashboard');
  const T = d.clients.reduce((t, c) => ({ submitted: t.submitted + c.submitted, review: t.review + c.review, approved: t.approved + c.approved, rejected: t.rejected + c.rejected, notified: t.notified + (c.chasedThisPeriod ? 1 : 0), missing: t.missing + (c.missing ? 1 : 0) }),
    { submitted: 0, review: 0, approved: 0, rejected: 0, notified: 0, missing: 0 });
  const stat = (n, label, color) => `<div class="stat"><b style="color:${color || 'var(--text)'}">${n}</b><span>${label}</span></div>`;
  main.innerHTML = `<h2>لوحة التحكم</h2>
    <div class="stats">
      ${stat(d.clients.length, 'عميل')}
      ${stat(T.submitted, 'مستند مقدّم')}
      ${stat(T.review, 'بانتظار المراجعة', T.review ? 'var(--accent)' : '')}
      ${stat(T.approved, 'مُرحّل', 'var(--good)')}
      ${stat(T.rejected, 'مرفوض', T.rejected ? 'var(--bad)' : '')}
      ${stat(`${T.notified}/${T.missing}`, 'بُلّغوا / لديهم نواقص', T.missing > T.notified ? 'var(--warn)' : '')}
    </div>
    ${d.unassigned ? `<div class="msg warning" style="cursor:pointer" data-nav="unassigned">${d.unassigned} ملف لم يُعرف عميله — اضغط لإسنادها</div>` : ''}
    <div class="card ai-mini" data-nav="ai" style="cursor:pointer;margin-bottom:14px">
      <div class="kv"><span>الذكاء الاصطناعي هذا الشهر (${d.ai.provider === 'gemini' ? 'Gemini' : 'Claude'})</span><span>${d.ai.requests} قراءة · ${usd(d.ai.cost)}${d.ai.budget ? ` من ${usd(d.ai.budget)}` : ''}</span></div>
      ${d.ai.budget ? bar(d.ai.pct, budgetColor(d.ai.pct)) : '<div class="muted" style="font-size:12px">حدّد ميزانية شهرية من صفحة الذكاء الاصطناعي لترى شريط الاستهلاك</div>'}
    </div>
    ${d.clients.length ? `<div class="cards">${d.clients.map((c) => {
      const done = c.approved + c.rejected;
      const pct = c.submitted ? (done / c.submitted) * 100 : 0;
      const notified = c.chasedThisPeriod ? `<span class="pill approved">نعم (${c.chasedThisPeriod})</span>` : c.missing ? '<span class="pill rejected">لا</span>' : '<span class="muted">لا حاجة</span>';
      return `<div class="card">
      <div class="title" data-client="${c.id}"><span class="dot" style="background:${esc(c.color)}"></span>${esc(c.name)}</div>
      <div class="kv"><span>المستندات المقدّمة</span><b>${c.submitted}</b></div>
      <div class="kv"><span>تمت المراجعة والاعتماد</span><span style="color:var(--good)">${c.approved}</span></div>
      <div class="kv"><span>مرفوض</span><span style="color:${c.rejected ? 'var(--bad)' : 'inherit'}">${c.rejected}</span></div>
      <div class="kv"><span>بانتظار المراجعة</span><b style="color:${c.review ? 'var(--accent)' : 'inherit'}">${c.review}</b></div>
      ${bar(pct)}<div class="muted" style="font-size:11px;margin:2px 0 8px">عولج ${Math.round(pct)}%</div>
      <div class="kv"><span>أوراق ناقصة</span><b style="color:${c.overdue ? 'var(--bad)' : 'inherit'}">${c.missing}${c.overdue ? ' · متأخر' : ''}</b></div>
      <div class="kv"><span>تم تبليغه</span>${notified}</div>
      ${c.alerts ? `<div class="kv"><span>تنبيهات (30 يوماً)</span><b style="color:var(--warn)">${c.alerts}</b></div>` : ''}
      ${c.lastChase ? `<div class="kv muted"><span>آخر تبليغ</span><span class="num">${esc(c.lastChase.slice(0, 10))}</span></div>` : ''}
      <div class="kv muted"><span>آخر مستند</span><span class="num">${esc((c.lastDoc || '—').slice(0, 10))}</span></div>
    </div>`; }).join('')}</div>
    <h3>مواعيد إقرار ALV</h3>
    ${d.calendar.length ? `<table><tr><th>العميل</th><th>الفترة</th><th>آخر موعد</th><th>المتبقي</th><th>الحالة</th></tr>${d.calendar.map((x) => `<tr data-client="${x.clientId}" style="cursor:pointer">
      <td><span class="dot" style="background:${esc(x.color)};display:inline-block"></span> ${esc(x.client)}</td><td class="num">${esc(x.period)}</td><td class="num">${esc(x.due)}</td>
      <td>${x.filed ? '—' : x.days < 0 ? `متأخر ${-x.days} يوماً` : `${x.days} يوماً`}</td><td><span class="pill ${DUE[x.status][0]}">${DUE[x.status][1]}</span></td></tr>`).join('')}</table>
      <div class="muted" style="margin-top:6px;font-size:12px">تصبح الفترة «مُقدّمة» عندما تقفلها من تبويب «القيود والفترات».</div>` : '<div class="muted">لا مواعيد قريبة</div>'}`
    : `<div class="empty">ابدأ بإضافة أول عميل من زر «+ عميل». سيُنشأ له مجلد داخل «01_الوارد» على سطح المكتب.</div>`}`;
}

// ===== صفحة الذكاء الاصطناعي =====
async function renderAI(main) {
  const a = await api('ai:get');
  const st = a.stats;
  const prov = (k) => {
    const p = a.providers[k];
    return `<div class="card prov ${a.provider === k ? 'active' : ''}">
      <div class="check" style="margin-bottom:10px"><input type="radio" name="prov" id="p_${k}" value="${k}" ${a.provider === k ? 'checked' : ''}><label for="p_${k}" style="margin:0;font-size:15px;color:var(--text)"><b>${p.label}</b> ${a.provider === k ? '<span class="pill approved">المستخدم الآن</span>' : ''}</label></div>
      <label>المفتاح ${a.hasKey[k] ? '<span style="color:var(--good)">(محفوظ)</span>' : '(غير محفوظ)'}</label>
      <div style="display:flex;gap:6px"><input id="k_${k}" type="password" dir="ltr" autocomplete="off" placeholder="${a.hasKey[k] ? 'اكتب مفتاحاً جديداً لاستبدال المحفوظ' : k === 'claude' ? 'sk-ant-...' : 'AIza...'}"><button class="small ghost" data-show="k_${k}" type="button">إظهار</button></div>
      <div class="grid2" style="margin-top:10px">
        <div><label>النموذج</label><select id="m_${k}">${[...new Set([a.model[k], ...p.models])].map((m) => `<option ${m === a.model[k] ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></div>
        ${k === 'gemini' ? `<div><label>نوع حساب Gemini</label><select id="g_tier"><option value="free" ${a.geminiTier !== 'paid' ? 'selected' : ''}>مجاني (بحدود يومية)</option><option value="paid" ${a.geminiTier === 'paid' ? 'selected' : ''}>مدفوع (الفوترة مفعّلة)</option></select></div>` : '<div></div>'}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
        <button class="ghost small" data-test="${k}" type="button">اختبار المفتاح</button>
        <button class="ghost small" data-url="${esc(p.keyUrl)}" type="button">الحصول على مفتاح</button>
        <button class="ghost small" data-url="${esc(p.billingUrl)}" type="button">الرصيد الحقيقي لدى ${k === 'claude' ? 'Anthropic' : 'Google'}</button>
        ${a.hasKey[k] ? `<button class="bad small" data-clear="${k}" type="button">حذف المفتاح</button>` : ''}
      </div>
      <div id="t_${k}" class="msgs"></div>
    </div>`;
  };
  const p = st.pct;
  main.innerHTML = `<h2>الذكاء الاصطناعي</h2>
    <div class="prov-grid">${prov('claude')}${prov('gemini')}</div>
    <div class="card" style="margin-top:14px">
      <h3 style="margin-top:0">الاستهلاك — ${esc(st.month)}</h3>
      <div class="stats" style="margin-bottom:12px">
        <div class="stat"><b>${st.ok_count}</b><span>فاتورة قُرئت</span></div>
        <div class="stat"><b style="color:${st.requests - st.ok_count ? 'var(--bad)' : 'inherit'}">${st.requests - st.ok_count}</b><span>محاولة فاشلة</span></div>
        <div class="stat"><b class="num">${Number(st.input).toLocaleString('fi-FI')}</b><span>رمز إدخال</span></div>
        <div class="stat"><b class="num">${Number(st.output).toLocaleString('fi-FI')}</b><span>رمز إخراج</span></div>
        <div class="stat"><b>${usd(st.cost)}</b><span>التكلفة التقديرية</span></div>
        <div class="stat"><b>${usd(st.avgPerDoc)}</b><span>متوسط الفاتورة</span></div>
      </div>
      <div class="grid2" style="align-items:end">
        <div><label>الميزانية الشهرية بالدولار (0 = بلا حد)</label><input id="budget" type="number" min="0" step="1" dir="ltr" value="${a.budget || ''}" placeholder="مثلاً 10"></div>
        <div class="check"><input type="checkbox" id="stopB" ${a.stopOnBudget ? 'checked' : ''}><label for="stopB" style="margin:0">أوقف القراءة تلقائياً عند بلوغ الميزانية</label></div>
      </div>
      ${a.budget ? `<div style="margin-top:14px">${bar(p, budgetColor(p))}
        <div class="kv" style="margin-top:6px"><span>مستهلك <b>${usd(st.cost)}</b> من ${usd(a.budget)} (${Math.round(p)}%)</span><span>المتبقي: <b style="color:${budgetColor(p)}">${usd(Math.max(0, st.remaining))}</b></span></div></div>` : ''}
      <div class="msg info" style="margin-top:12px">Anthropic و Google لا يتيحان معرفة رصيدك الحقيقي عبر المفتاح. الأرقام هنا يحسبها التطبيق من كل قراءة بالأسعار المعلنة، وهي تقديرية. لمعرفة الرصيد الفعلي اضغط زر «الرصيد الحقيقي».${a.geminiTier !== 'paid' ? ' حساب Gemini المجاني لا يكلّف شيئاً، لذلك تظهر تكلفته صفراً.' : ''}</div>
    </div>
    <div style="margin:14px 0"><button id="aiSave">حفظ</button></div>
    ${st.byProvider.length ? `<h3>حسب النموذج</h3><table><tr><th>النموذج</th><th>القراءات</th><th>رموز الإدخال</th><th>رموز الإخراج</th><th>التكلفة</th></tr>${st.byProvider.map((r) => `<tr><td class="num">${esc(r.model)}</td><td>${r.requests}</td><td class="num">${Number(r.input).toLocaleString('fi-FI')}</td><td class="num">${Number(r.output).toLocaleString('fi-FI')}</td><td class="num">${usd(r.cost)}</td></tr>`).join('')}</table>` : ''}
    <h3>آخر القراءات</h3>
    ${st.recent.length ? `<table><tr><th>الوقت</th><th>العميل</th><th>الملف</th><th>النموذج</th><th>الرموز</th><th>التكلفة</th><th>النتيجة</th></tr>${st.recent.map((r) => {
      const cl = S.clients.find((x) => x.id === r.client_id);
      return `<tr><td class="num">${esc(r.ts)}</td><td>${esc(cl ? cl.name : '—')}</td><td style="font-size:12px">${esc(r.file || '')}</td><td class="num" style="font-size:12px">${esc(r.model)}</td>
        <td class="num">${Number(r.input_tokens + r.output_tokens).toLocaleString('fi-FI')}</td><td class="num">${r.cost_usd == null ? '—' : usd(r.cost_usd)}</td>
        <td>${r.ok ? '<span class="pill approved">نجحت</span>' : `<span class="pill rejected">فشلت</span><div class="muted" style="font-size:11px">${esc(r.error || '')}</div>`}</td></tr>`;
    }).join('')}</table>` : '<div class="empty">لا قراءات بعد هذا الشهر</div>'}`;

  const collect = () => ({
    provider: (main.querySelector('input[name="prov"]:checked') || {}).value,
    keys: { claude: $('#k_claude', main).value, gemini: $('#k_gemini', main).value },
    models: { claude: $('#m_claude', main).value, gemini: $('#m_gemini', main).value },
    geminiTier: $('#g_tier', main).value,
    budget: $('#budget', main).value,
    stopOnBudget: $('#stopB', main).checked,
  });
  $('#aiSave', main).onclick = async () => { try { await api('ai:set', collect()); toast('حُفظت إعدادات الذكاء الاصطناعي'); render(); } catch (e) { fail(e); } };
  main.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.show) { const i = $('#' + b.dataset.show, main); i.type = i.type === 'password' ? 'text' : 'password'; b.textContent = i.type === 'password' ? 'إظهار' : 'إخفاء'; }
      else if (b.dataset.url) await api('shell:openUrl', b.dataset.url);
      else if (b.dataset.clear) { if (!confirm('حذف المفتاح المحفوظ؟')) return; await api('ai:clearKey', b.dataset.clear); render(); }
      else if (b.dataset.test) {
        const k = b.dataset.test;
        const out = $('#t_' + k, main);
        if ($('#k_' + k, main).value) await api('ai:set', collect()); // احفظ المفتاح المكتوب قبل الاختبار
        out.innerHTML = '<div class="muted">جارٍ الاختبار...</div>';
        const r = await api('ai:test', k);
        out.innerHTML = r.ok
          ? `<div class="msg info" style="background:var(--good-soft);color:var(--good)">المفتاح يعمل ✓${r.modelOk === false ? '' : ` — النموذج ${esc(r.model || '')} متاح`}</div>${r.modelOk === false ? `<div class="msg warning">النموذج ${esc(r.model)} غير موجود في حسابك. اختر نموذجاً آخر.</div>` : ''}`
          : `<div class="msg error">${esc(r.message)}</div>`;
      }
    } catch (err) { fail(err); }
  };
  main.onchange = (e) => { if (e.target.name === 'prov') $$('.prov', main).forEach((c) => c.classList.toggle('active', c.contains(e.target))); };
}

// ===== غير محدد =====
async function renderUnassigned(main) {
  const list = await api('unassigned:list');
  const opts = S.clients.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  main.innerHTML = `<h2>ملفات لم يُعرف عميلها</h2>
    <div class="muted" style="margin-bottom:12px">ضع الملفات مستقبلاً في مجلد العميل داخل «01_الوارد» لتُعرف مباشرة.</div>
    ${list.length ? `<table><tr><th>الملف</th><th>البائع</th><th>المشتري</th><th>الإجمالي</th><th>إسناد إلى</th><th>دور العميل</th><th></th></tr>
    ${list.map((u) => `<tr data-id="${u.id}">
      <td><a href="#" data-open="${esc(u.file_path)}">${esc(u.file_name)}</a>${u.error ? `<div class="muted" style="font-size:12px">${esc(u.error)}</div>` : ''}</td>
      <td>${esc(u.raw?.seller?.name || '—')}<div class="muted num">${esc(u.raw?.seller?.y_tunnus || '')}</div></td>
      <td>${esc(u.raw?.buyer?.name || '—')}<div class="muted num">${esc(u.raw?.buyer?.y_tunnus || '')}</div></td>
      <td class="num">${u.raw?.totals ? fmt(u.raw.totals.gross) : '—'}</td>
      <td><select class="as-client">${opts}</select></td>
      <td><select class="as-role"><option value="buyer">مشترٍ (مشتريات/مصروف)</option><option value="seller">بائع (مبيعات)</option></select></td>
      <td><button class="small" data-assign="${u.id}" ${S.clients.length ? '' : 'disabled'}>إسناد</button></td></tr>`).join('')}</table>`
    : '<div class="empty">لا توجد ملفات غير محددة</div>'}`;
}

// ===== صفحة العميل =====
const TABS = [['review', 'المراجعة'], ['assistant', 'اسأل المساعد'], ['docs', 'المستندات'], ['invoices', 'فواتير المبيعات'], ['bank', 'البنك'], ['followup', 'النواقص والمطالبة'], ['journal', 'القيود والفترات'], ['assets', 'الأصول'], ['reports', 'التقارير'], ['payroll', 'الرواتب'], ['annual', 'إقفال السنة'], ['accounts', 'دليل الحسابات'], ['audit', 'السجل'], ['info', 'بيانات العميل']];

async function renderClient(main) {
  const c = currentClient();
  if (!c) return go('dashboard');
  const seq = (S.seq = (S.seq || 0) + 1);
  const accounts = await api('accounts:list', c.id);
  if (seq !== S.seq) return;
  S.accounts[c.id] = accounts;
  main.innerHTML = `<div class="tabs">${TABS.map(([k, l]) => `<div class="tab ${S.tab === k ? 'active' : ''}" data-tab="${k}">${l}</div>`).join('')}</div><div id="tabBody"></div>`;
  const body = $('#tabBody');
  const fn = { review: tabReview, assistant: tabAssistant, docs: tabDocs, invoices: tabInvoices, assets: tabAssets, payroll: tabPayroll, annual: tabAnnual, bank: tabBank, followup: tabFollowup, journal: tabJournal, reports: tabReports, accounts: tabAccounts, audit: tabAudit, info: tabInfo }[S.tab];
  await fn(body, c);
}

// ----- المراجعة -----
async function tabReview(body, c) {
  const docs = await api('docs:list', c.id, 'review');
  if (!body.isConnected) return;
  if (!docs.find((d) => d.id === S.docId)) S.docId = docs[0]?.id || null;
  body.innerHTML = `<div class="toolbar"><button class="ghost" data-act="manual">+ مستند يدوي</button><button class="ghost" data-act="open-inbox">فتح مجلد وارد العميل</button>
    <span class="muted">${docs.length} بانتظار المراجعة</span></div>
    <div class="review-layout"><div class="queue">${docs.map((d) => `<div class="q-item ${d.id === S.docId ? 'active' : ''}" data-doc="${d.id}">
      <span class="amt">${fmt(d.doc.totals?.gross)}</span><b>${esc(d.doc.party?.name || d.file_name || 'مستند')}</b>
      <div class="muted" style="font-size:12px">${esc(DOC_TYPES[d.doc.doc_type] || '')} · ${esc(d.doc.invoice_date || '')}${d.check.errors.length ? ' · <span style="color:var(--bad)">يحتاج تصحيح</span>' : d.check.warnings.length ? ' · <span style="color:var(--warn)">تنبيهات</span>' : ''}</div></div>`).join('') || '<div class="muted" style="padding:14px">لا شيء بانتظار المراجعة</div>'}</div>
    <div id="editorWrap">${S.docId ? '' : '<div class="empty">كل المستندات مراجعة. ضع فواتير جديدة في مجلد العميل داخل «01_الوارد».</div>'}</div></div>`;
  if (S.docId) renderEditor($('#editorWrap'), c, docs.find((d) => d.id === S.docId));
}

function renderEditor(wrap, c, dv) {
  const cur = JSON.parse(JSON.stringify(dv.doc));
  const conf = cur.confidence || {};
  const low = (k) => (conf[k] !== undefined && Number(conf[k]) < 0.8 ? 'low' : '');
  const accOpts = (sel) => S.accounts[c.id].filter((a) => a.active && ['expense', 'asset'].includes(a.type))
    .map((a) => `<option value="${a.number}" ${a.number === sel ? 'selected' : ''}>${a.number} ${esc(accName(a))}</option>`).join('');
  const preview = dv.fileUrl
    ? (/\.pdf$/i.test(dv.file_name || '') ? `<iframe src="${esc(dv.fileUrl)}#view=FitH"></iframe>` : `<img src="${esc(dv.fileUrl)}" alt="">`)
    : '<div class="empty" style="margin:16px">لا يوجد ملف مرفق</div>';
  const isSales = () => cur.doc_type === 'sales';

  wrap.className = 'editor';
  wrap.innerHTML = `<div class="preview">${preview}</div><div class="form" id="form"></div>`;
  const form = $('#form', wrap);

  function draw() {
    form.innerHTML = `
      ${dv.ai_error ? `<div class="msg info">${esc(dv.ai_error)}</div>` : ''}
      ${cur.notes ? `<div class="msg info">${esc(cur.notes)}</div>` : ''}
      <div class="grid3">
        <div><label>نوع المستند</label><select data-k="doc_type">${Object.entries(DOC_TYPES).map(([k, l]) => `<option value="${k}" ${cur.doc_type === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label>الدفع</label><select data-k="paid"><option value="0" ${!cur.paid ? 'selected' : ''}>آجل (ذمم)</option><option value="1" ${cur.paid ? 'selected' : ''}>مدفوع (بنك)</option></select></div>
        <div><label>العملة</label><input data-k="currency" value="${esc(cur.currency)}"></div>
      </div>
      <h3>${isSales() ? 'المشتري' : 'المورّد'}</h3>
      <div class="grid3">
        <div><label>الاسم</label><input data-k="party.name" class="${low('seller')}" value="${esc(cur.party.name)}"></div>
        <div><label>Y-tunnus</label><input data-k="party.y_tunnus" class="num" value="${esc(cur.party.y_tunnus)}"></div>
        <div><label>رقم ALV</label><input data-k="party.vat_number" class="num" value="${esc(cur.party.vat_number)}"></div>
      </div>
      <h3>الفاتورة</h3>
      <div class="grid3">
        <div><label>رقم الفاتورة</label><input data-k="invoice_number" class="num ${low('invoice_number')}" value="${esc(cur.invoice_number)}"></div>
        <div><label>التاريخ</label><input type="date" data-k="invoice_date" class="${low('invoice_date')}" value="${esc(cur.invoice_date)}"></div>
        <div><label>الاستحقاق</label><input type="date" data-k="due_date" value="${esc(cur.due_date)}"></div>
        <div><label>IBAN</label><input data-k="iban" class="num" value="${esc(cur.iban)}"></div>
        <div><label>الرقم المرجعي (viite)</label><input data-k="reference" class="num" value="${esc(cur.reference)}"></div>
      </div>
      <h3>السطور</h3>
      <table class="lines ${low('lines')}"><tr><th>الوصف</th><th style="width:30%">الحساب</th><th>الصافي</th><th style="width:80px">ALV %</th><th>الضريبة</th><th></th></tr>
      ${cur.lines.map((l, i) => `<tr>
        <td><input data-l="${i}" data-f="description" value="${esc(l.description)}"></td>
        <td>${isSales() ? '<span class="muted">تلقائي حسب النسبة</span>' : `<select data-l="${i}" data-f="account">${accOpts(l.account)}</select>`}</td>
        <td><input data-l="${i}" data-f="net" class="num" type="number" step="0.01" value="${l.net}"></td>
        <td><select data-l="${i}" data-f="vat_rate" class="rateSel"></select></td>
        <td><input data-l="${i}" data-f="vat" class="num" type="number" step="0.01" value="${l.vat}"></td>
        <td>${cur.lines.length > 1 ? `<button class="small ghost" data-del="${i}">×</button>` : ''}</td></tr>`).join('')}
      </table>
      <button class="small ghost" data-act="add-line" style="margin-top:6px">+ سطر</button>
      <h3>المجاميع</h3>
      <div class="grid3">
        <div><label>الصافي</label><input data-k="totals.net" class="num ${low('totals')}" type="number" step="0.01" value="${cur.totals.net}"></div>
        <div><label>الضريبة</label><input data-k="totals.vat" class="num ${low('totals')}" type="number" step="0.01" value="${cur.totals.vat}"></div>
        <div><label>الإجمالي</label><input data-k="totals.gross" class="num ${low('totals')}" type="number" step="0.01" value="${cur.totals.gross}"></div>
      </div>
      <button class="small ghost" data-act="sync-totals" style="margin-top:6px">اعتماد مجاميع السطور</button>
      <div class="msgs" id="msgs"></div>
      <div class="actions"><button class="good" data-act="approve">موافقة وترحيل</button><button class="ghost" data-act="save">حفظ التعديلات</button><span class="sp"></span>
        ${dv.file_path ? '<button class="ghost" data-act="reread" title="إعادة القراءة بالذكاء الاصطناعي">إعادة القراءة</button><button class="ghost" data-act="open-file">فتح الملف</button>' : ''}<button class="bad" data-act="reject">رفض</button></div>`;
    fillRates();
    check();
  }

  async function fillRates() {
    const rates = await api('vat:rates', cur.invoice_date || today()).catch(() => []);
    $$('.rateSel', form).forEach((sel) => {
      const i = Number(sel.dataset.l);
      const v = Number(cur.lines[i].vat_rate);
      const list = rates.map((r) => Number(r.rate));
      if (!list.includes(v)) list.push(v);
      sel.innerHTML = list.map((r) => `<option value="${r}" ${r === v ? 'selected' : ''}>${r}</option>`).join('');
    });
  }

  let t;
  function check() {
    clearTimeout(t);
    t = setTimeout(async () => {
      const res = await api('docs:validate', cur).catch(() => null);
      const sumNet = r2(cur.lines.reduce((s, l) => s + Number(l.net || 0), 0));
      const sumVat = r2(cur.lines.reduce((s, l) => s + Number(l.vat || 0), 0));
      const box = $('#msgs', form);
      if (!box || !res) return;
      box.innerHTML = `<div class="msg info">مجموع السطور: صافي ${fmt(sumNet)} + ضريبة ${fmt(sumVat)} = ${fmt(sumNet + sumVat)} €</div>`
        + res.errors.map((m) => `<div class="msg error">${esc(m)}</div>`).join('')
        + res.warnings.map((m) => `<div class="msg warning">${esc(m)}</div>`).join('')
        + (res.ok && !res.warnings.length ? '<div class="msg info" style="background:var(--good-soft);color:var(--good)">جاهز للترحيل</div>' : '');
      $('[data-act="approve"]', form).disabled = !res.ok;
      const ins = await api('docs:insights', c.id, cur, dv.id).catch(() => []);
      if ($('#msgs', form)) $('#msgs', form).insertAdjacentHTML('afterbegin', ins.map((i) => `<div class="msg ${i.level === 'warning' ? 'warning' : 'info'}">⚑ ${esc(i.text)}</div>`).join(''));
    }, 250);
  }

  function setPath(k, v) {
    const p = k.split('.');
    let o = cur;
    while (p.length > 1) o = o[p.shift()];
    o[p[0]] = v;
  }

  form.addEventListener('input', (e) => {
    const el = e.target;
    S.dirty = true;
    if (el.dataset.k) {
      let v = el.value;
      if (el.type === 'number') v = r2(v);
      if (el.dataset.k === 'paid') v = v === '1';
      setPath(el.dataset.k, v);
      if (el.dataset.k === 'doc_type') {
        cur.lines.forEach((l) => { l.account = v === 'sales' ? null : l.account || '4000'; });
        draw();
      }
      if (el.dataset.k === 'invoice_date') fillRates();
    } else if (el.dataset.l !== undefined) {
      const l = cur.lines[Number(el.dataset.l)];
      const f = el.dataset.f;
      l[f] = ['net', 'vat', 'vat_rate'].includes(f) ? Number(el.value) : el.value;
      if (f === 'net' || f === 'vat_rate') {
        l.vat = r2((Number(l.net) * Number(l.vat_rate)) / 100);
        const vatIn = $(`[data-l="${el.dataset.l}"][data-f="vat"]`, form);
        if (vatIn) vatIn.value = l.vat;
      }
      if (dv.source === 'manual') syncTotals(false);
    }
    check();
  });

  function syncTotals(redraw = true) {
    const net = r2(cur.lines.reduce((s, l) => s + Number(l.net || 0), 0));
    const vat = r2(cur.lines.reduce((s, l) => s + Number(l.vat || 0), 0));
    cur.totals = { net, vat, gross: r2(net + vat) };
    if (redraw) draw();
    else { $('[data-k="totals.net"]', form).value = net; $('[data-k="totals.vat"]', form).value = vat; $('[data-k="totals.gross"]', form).value = r2(net + vat); }
  }

  form.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.del !== undefined) { cur.lines.splice(Number(b.dataset.del), 1); S.dirty = true; return draw(); }
    const act = b.dataset.act;
    try {
      if (act === 'add-line') {
        cur.lines.push({ description: '', account: isSales() ? null : cur.lines[0]?.account || '4000', net: 0, vat_rate: 25.5, vat: 0 });
        S.dirty = true; draw();
      } else if (act === 'sync-totals') { syncTotals(); S.dirty = true; }
      else if (act === 'save') { await api('docs:saveDraft', c.id, dv.id, cur); S.dirty = false; toast('حُفظت التعديلات'); }
      else if (act === 'open-file') await api('shell:openFile', dv.file_path);
      else if (act === 'reread') {
        if (S.dirty && !confirm('ستُستبدل تعديلاتك بقراءة جديدة. متابعة؟')) return;
        b.disabled = true; b.textContent = 'جارٍ القراءة...';
        await api('docs:reread', c.id, dv.id);
        S.dirty = false; toast('أُعيدت القراءة'); render();
      }
      else if (act === 'approve') {
        b.disabled = true;
        await api('docs:approve', c.id, dv.id, cur);
        S.dirty = false; S.docId = null;
        toast('تم الترحيل ونُقل الملف إلى «تمت المراجعة»');
        await refreshSidebar(); render();
      } else if (act === 'reject') {
        const v = await ask({ title: 'رفض المستند', fields: [{ name: 'reason', label: 'سبب الرفض (يُحفظ مع الملف في مجلد المرفوض)', type: 'textarea' }], ok: 'رفض', danger: true });
        if (!v) return;
        await api('docs:reject', c.id, dv.id, v.reason);
        S.dirty = false; S.docId = null;
        toast('رُفض المستند ونُقل إلى «المرفوض»');
        await refreshSidebar(); render();
      }
    } catch (err) { b.disabled = false; fail(err); }
  });

  draw();
}


// ----- فواتير المبيعات -----
async function tabInvoices(body, c) {
  if (tabInvoices.form) return invoiceForm(body, c);
  const list = await api('inv:list', c.id);
  if (!body.isConnected) return;
  body.innerHTML = `${!c.iban || !c.address ? '<div class="msg warning">أضف عنوان العميل و IBAN من «بيانات العميل» ← تعديل، ليظهرا في الفاتورة ويعمل الرقم المرجعي والشيفرة الافتراضية.</div>' : ''}
    <div class="toolbar"><button id="newInv">+ فاتورة مبيعات جديدة</button><span class="muted">تُرحّل الفاتورة مباشرة كمبيعات، وتُحفظ PDF في مجلد العميل.</span></div>
    ${list.length ? `<table><tr><th>الرقم</th><th>التاريخ</th><th>المشتري</th><th>الإجمالي €</th><th>الاستحقاق</th><th>الرقم المرجعي</th><th>الدفع</th><th></th></tr>
    ${list.map((i) => `<tr><td class="num"><b>${esc(i.doc.invoice_number)}</b></td><td class="num">${esc(i.doc.invoice_date)}</td><td>${esc(i.doc.party.name)}</td>
      <td class="num">${fmt(i.doc.totals.gross)}</td><td class="num">${esc(i.doc.due_date)}</td><td class="num">${esc(i.doc.reference)}</td>
      <td>${i.doc.credit_of ? `<span class="pill">إشعار دائن لـ ${esc(i.doc.credit_of)}</span>` : i.doc.credited_by ? `<span class="pill rejected">أُلغيت بالإشعار ${esc(i.doc.credited_by)}</span>` : i.paid ? '<span class="pill approved">مدفوعة</span>' : i.doc.due_date < today() ? '<span class="pill rejected">متأخرة</span>' : '<span class="pill review">مفتوحة</span>'}</td>
      <td style="white-space:nowrap">${i.file ? `<button class="small ghost" data-open="${esc(i.file)}">PDF</button>` : ''} ${!i.doc.credit_of && !i.doc.credited_by ? `<button class="small ghost" data-credit="${i.id}" data-num="${esc(i.doc.invoice_number)}">إشعار دائن</button>` : ''}</td></tr>`).join('')}</table>
      <div class="muted" style="margin-top:6px;font-size:12px">تصبح «مدفوعة» عند مطابقتها مع حركة البنك في تبويب «البنك».</div>`
    : '<div class="empty">لم تصدر فواتير بعد</div>'}`;
  body.onclick = async (e) => {
    const b = e.target.closest('[data-credit]');
    if (!b) return;
    try {
      const v = await ask({ title: `إشعار دائن للفاتورة ${b.dataset.num}`, html: '<div class="msg info">يُصدر إشعار دائن (Hyvityslasku) يلغي الفاتورة كاملة بقيد بمبالغ سالبة، ويُحفظ PDF. لا تُحذف الفاتورة الأصلية.</div>',
        fields: [{ name: 'reason', label: 'السبب (يظهر في الإشعار)' }, { name: 'send', label: 'أرسله بالإيميل إلى المشتري', type: 'checkbox', value: false }], ok: 'إصدار الإشعار', danger: true });
      if (!v) return;
      const r = await api('inv:credit', c.id, Number(b.dataset.credit), v.reason, v.send);
      toast(`صدر إشعار الدائن ${r.number}${r.emailed ? ' وأُرسل' : ''}`); render();
    } catch (err) { fail(err); }
  };
  $('#newInv', body).onclick = () => { tabInvoices.form = { items: [{ description: '', qty: 1, unit: 'kpl', price: '', vat_rate: 25.5 }], customer: {}, date: today(), paymentDays: c.payment_days || 14, send: false }; render(); };
}

async function invoiceForm(body, c) {
  const f = tabInvoices.form;
  const [next, customers, rates] = await Promise.all([api('inv:next', c.id), api('inv:customers', c.id), api('vat:rates', f.date)]);
  if (!body.isConnected) return;
  f.number = f.number || next;
  const rateOpts = (v) => [...new Set([...rates.map((r) => Number(r.rate)), Number(v)])].map((r) => `<option ${r === Number(v) ? 'selected' : ''}>${r}</option>`).join('');
  const calc = () => {
    let net = 0, vat = 0;
    for (const i of f.items) { const n = Math.round(Number(i.qty || 0) * Math.round(Number(i.price || 0) * 100)); net += n; vat += Math.round((n * Number(i.vat_rate)) / 100); }
    return { net: net / 100, vat: vat / 100, gross: (net + vat) / 100 };
  };
  const draw = () => {
    const t = calc();
    body.innerHTML = `<div class="card" style="max-width:980px">
      <h3 style="margin-top:0">فاتورة مبيعات — ${esc(c.name)}</h3>
      <div class="grid3">
        <div><label>رقم الفاتورة</label><input data-f="number" type="number" dir="ltr" value="${f.number}"></div>
        <div><label>التاريخ</label><input data-f="date" type="date" value="${esc(f.date)}"></div>
        <div><label>مدة الدفع (أيام)</label><input data-f="paymentDays" type="number" dir="ltr" value="${f.paymentDays}"></div>
      </div>
      <h3>المشتري</h3>
      <div class="grid2">
        <div><label>الاسم</label><input data-c="name" list="custList" value="${esc(f.customer.name || '')}" placeholder="اكتب أو اختر مشترياً سابقاً"><datalist id="custList">${customers.map((x) => `<option value="${esc(x.name)}">`).join('')}</datalist></div>
        <div><label>Y-tunnus</label><input data-c="y_tunnus" dir="ltr" value="${esc(f.customer.y_tunnus || '')}"></div>
        <div><label>العنوان</label><textarea data-c="address" rows="2" dir="auto">${esc(f.customer.address || '')}</textarea></div>
        <div><label>الإيميل</label><input data-c="email" dir="ltr" value="${esc(f.customer.email || '')}"></div>
      </div>
      <h3>السطور</h3>
      <table class="lines"><tr><th>الوصف</th><th>الكمية</th><th>الوحدة</th><th>سعر الوحدة € (بلا ضريبة)</th><th>ALV %</th><th>المجموع</th><th></th></tr>
      ${f.items.map((i, k) => `<tr><td><input data-i="${k}" data-k="description" dir="auto" value="${esc(i.description)}"></td>
        <td><input data-i="${k}" data-k="qty" type="number" step="0.01" dir="ltr" value="${i.qty}"></td>
        <td><input data-i="${k}" data-k="unit" dir="ltr" value="${esc(i.unit || 'kpl')}"></td>
        <td><input data-i="${k}" data-k="price" type="number" step="0.01" dir="ltr" value="${i.price}"></td>
        <td><select data-i="${k}" data-k="vat_rate">${rateOpts(i.vat_rate)}</select></td>
        <td class="num" id="rt${k}">${fmt(Number(i.qty || 0) * Number(i.price || 0))}</td>
        <td>${f.items.length > 1 ? `<button class="small ghost" data-del="${k}">×</button>` : ''}</td></tr>`).join('')}</table>
      <button class="small ghost" id="addItem" style="margin-top:6px">+ سطر</button>
      <div class="grid3" style="margin-top:14px">
        <div class="stat"><b id="tNet">${fmt(t.net)} €</b><span>بلا ضريبة</span></div><div class="stat"><b id="tVat">${fmt(t.vat)} €</b><span>الضريبة</span></div><div class="stat"><b id="tGross">${fmt(t.gross)} €</b><span>المستحق</span></div>
      </div>
      <div style="margin-top:10px"><label>ملاحظة تظهر في الفاتورة (اختياري)</label><input data-f="info" dir="auto" value="${esc(f.info || '')}"></div>
      <div class="check" style="margin-top:12px"><input type="checkbox" id="sendInv" ${f.send ? 'checked' : ''}><label for="sendInv" style="margin:0">أرسلها بالإيميل إلى المشتري بعد الإصدار</label></div>
      <div class="actions"><button class="good" id="issueInv">إصدار وترحيل</button><button class="ghost" id="prevInv">معاينة PDF</button><span class="sp"></span><button class="ghost" id="cancelInv">إلغاء</button></div>
    </div>`;
  };
  draw();
  body.oninput = (e) => {
    const el = e.target;
    if (el.dataset.f) f[el.dataset.f] = el.value;
    else if (el.dataset.c) {
      f.customer[el.dataset.c] = el.value;
      if (el.dataset.c === 'name') {
        const known = customers.find((x) => x.name === el.value);
        if (known) { Object.assign(f.customer, { y_tunnus: known.y_tunnus, address: known.address, email: known.email }); draw(); }
      }
    } else if (el.dataset.i !== undefined) {
      const k = Number(el.dataset.i);
      f.items[k][el.dataset.k] = el.value;
      // تحديث المجاميع فقط دون إعادة الرسم (حتى لا يخرج المؤشر من الخانة)
      const it = f.items[k];
      const rt = $('#rt' + k, body);
      if (rt) rt.textContent = fmt(Number(it.qty || 0) * Number(it.price || 0));
      const t = calc();
      $('#tNet', body).textContent = fmt(t.net) + ' €'; $('#tVat', body).textContent = fmt(t.vat) + ' €'; $('#tGross', body).textContent = fmt(t.gross) + ' €';
    } else if (el.id === 'sendInv') f.send = el.checked;
  };
  body.onchange = (e) => { if (e.target.id === 'sendInv') f.send = e.target.checked; };
  body.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const form = () => ({ number: Number(f.number), date: f.date, paymentDays: Number(f.paymentDays), customer: f.customer, info: f.info, items: f.items.map((i) => ({ ...i, qty: Number(i.qty), price: Number(i.price), vat_rate: Number(i.vat_rate) })) });
    try {
      if (b.id === 'addItem') { f.items.push({ description: '', qty: 1, unit: 'kpl', price: '', vat_rate: f.items[f.items.length - 1].vat_rate }); draw(); }
      else if (b.dataset.del !== undefined) { f.items.splice(Number(b.dataset.del), 1); draw(); }
      else if (b.id === 'cancelInv') { tabInvoices.form = null; render(); }
      else if (b.id === 'prevInv') await api('inv:preview', c.id, form());
      else if (b.id === 'issueInv') {
        if (!confirm(`إصدار الفاتورة ${f.number} وترحيلها؟ لا يمكن تغيير رقمها بعد الإصدار.`)) return;
        b.disabled = true;
        const r = await api('inv:issue', c.id, form(), f.send);
        tabInvoices.form = null;
        toast(`صدرت الفاتورة ${r.number} ورُحّلت${r.emailed ? ' وأُرسلت بالإيميل' : ''}`);
        render();
      }
    } catch (err) { b.disabled = false; fail(err); }
  };
}

// ----- الأصول والإهلاك -----
async function tabAssets(body, c) {
  const year = tabAssets.year || String(new Date().getFullYear() - (new Date().getMonth() < 3 ? 1 : 0));
  const [list, cats, prev, rec] = await Promise.all([api('assets:list', c.id), api('assets:categories'), api('assets:preview', c.id, year), api('assets:reconcile', c.id, `${year}-12-31`)]);
  if (!body.isConnected) return;
  const tot = list.reduce((s, a) => ({ cost: s.cost + a.cost, acc: s.acc + a.accumulated, bv: s.bv + a.bookValue }), { cost: 0, acc: 0, bv: 0 });
  body.innerHTML = `<div class="toolbar"><button id="addAsset">+ أصل</button>
      <div><label>سنة الإهلاك</label><input id="depYear" type="number" dir="ltr" value="${year}" style="width:110px"></div>
      <span class="muted">فواتير الشراء المرحّلة على الحسابات 1000 و1050 و1100 تُضاف هنا تلقائياً.</span></div>
    ${rec.filter((r) => !r.ok).map((r) => `<div class="msg warning">حساب ${esc(r.account)}: الرصيد في الدفاتر ${fmt(r.books)} € لا يطابق سجل الأصول ${fmt(r.register)} € (الفرق ${fmt(r.diff)} €). غالباً أُضيف أصل يدوياً دون ترحيل فاتورة شرائه، أو رُحّلت فاتورة على الحساب دون أن تُسجّل كأصل.</div>`).join('')}
    ${list.length ? `<table><tr><th>الأصل</th><th>الفئة</th><th>تاريخ الشراء</th><th>التكلفة €</th><th>الإهلاك المتراكم</th><th>القيمة الدفترية</th><th>الطريقة</th></tr>
    ${list.map((a) => `<tr><td><b>${esc(a.name)}</b>${a.disposed ? ' <span class="pill">مستبعد</span>' : ''}</td><td>${esc(a.cat?.ar || a.category)}<div class="muted" style="font-size:11px">${esc(a.account)} · ${esc(a.cat?.fi || '')}</div></td>
      <td class="num">${esc(a.acquired)}</td><td class="num">${fmt(a.cost)}</td><td class="num">${fmt(a.accumulated)}</td><td class="num"><b>${fmt(a.bookValue)}</b></td>
      <td>${a.method === 'declining' ? `${a.rate}% من الرصيد المتبقي` : `قسط ثابت ${a.years} سنوات`}</td></tr>`).join('')}
      <tr class="total"><td colspan="3">المجموع</td><td class="num">${fmt(tot.cost)}</td><td class="num">${fmt(tot.acc)}</td><td class="num">${fmt(tot.bv)}</td><td></td></tr></table>`
    : '<div class="empty">لا توجد أصول. أضفها يدوياً، أو رحّل فاتورة شراء على حساب 1100 الآلات والمعدات.</div>'}
    <h3>إهلاك سنة ${esc(year)}</h3>
    ${prev.items.length ? `<table><tr><th>الأصل</th><th>القاعدة</th><th>قبل</th><th>الإهلاك</th><th>بعد</th></tr>
      ${prev.items.map((i) => `<tr><td>${esc(i.name)}</td><td style="font-size:12px">${esc(i.rule)}</td><td class="num">${fmt(i.before)}</td><td class="num"><b>${fmt(i.amount)}</b></td><td class="num">${fmt(i.after)}</td></tr>`).join('')}
      <tr class="total"><td colspan="3">المجموع (من حـ 6800 إلى حسابات الأصول، بتاريخ ${esc(prev.date)})</td><td class="num">${fmt(prev.total)}</td><td></td></tr></table>
      <div style="margin-top:10px"><button class="good" id="runDep">ترحيل إهلاك ${esc(year)}</button></div>`
    : `<div class="muted">${prev.alreadyRun ? `رُحّل إهلاك ${esc(year)}.` : 'لا يوجد إهلاك لهذه السنة.'}</div>`}
    ${prev.alreadyRun ? `<div style="margin-top:10px"><button class="bad" id="undoDep">إلغاء إهلاك ${esc(year)}</button></div>` : ''}
    <div class="msg info" style="margin-top:14px">القواعد: الآلات والمعدات حتى 25% سنوياً من الرصيد المتبقي، ويُشطب الرصيد كله إذا كان 1200 € أو أقل. المباني التجارية 7%، والمكتبية والسكنية 4%. الأصول غير الملموسة بقسط ثابت.</div>`;
  $('#depYear', body).onchange = (e) => { tabAssets.year = e.target.value; render(); };
  body.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.id === 'addAsset') {
        const v = await ask({ title: 'أصل جديد', html: '<div class="msg info">الإضافة اليدوية للأصول المسجّلة سابقاً في الدفاتر فقط (رصيد افتتاحي). الأصل الجديد: رحّل فاتورة شرائه على حساب 1100 أو 1050 أو 1000، فيُضاف هنا تلقائياً.</div>', fields: [
          { name: 'name', label: 'الاسم' },
          { name: 'category', label: 'الفئة', type: 'select', value: 'machinery', options: Object.entries(cats).map(([k, x]) => [k, `${x.ar} — ${x.method === 'declining' ? x.rate + '%' : x.years + ' سنوات'}`]) },
          { name: 'acquired', label: 'تاريخ الشراء / بدء الاستخدام', type: 'date', value: today() },
          { name: 'cost', label: 'التكلفة بلا ضريبة €', type: 'number' },
          { name: 'rate', label: 'نسبة الإهلاك % (للرصيد المتبقي — اتركها للحد الأقصى)', type: 'number' },
          { name: 'years', label: 'عدد السنوات (للقسط الثابت)', type: 'number' },
        ] });
        if (!v) return;
        await api('assets:add', c.id, { ...v, rate: v.rate === '' ? undefined : v.rate, years: v.years === '' ? undefined : v.years });
        toast('أُضيف الأصل'); render();
      } else if (b.id === 'runDep') {
        if (!confirm(`ترحيل إهلاك ${year} بمبلغ ${fmt(prev.total)} €؟`)) return;
        const r = await api('assets:run', c.id, year); toast(`رُحّل قيد الإهلاك رقم ${r.number}`); render();
      } else if (b.id === 'undoDep') {
        if (!confirm(`إلغاء إهلاك ${year}؟ سيُنشأ قيد عكسي.`)) return;
        await api('assets:undo', c.id, year); toast('أُلغي الإهلاك بقيد عكسي'); render();
      }
    } catch (err) { fail(err); }
  };
}

// ----- القوائم السنوية وإقفال السنة -----
async function tabAnnual(body, c) {
  const year = tabAnnual.year || String(new Date().getFullYear() - 1);
  const a = await api('annual:get', c.id, year);
  if (!body.isConnected) return;
  const extra = tabAnnual.extra || (tabAnnual.extra = { staff: '', place: '', signer1: c.contact_name || '', notes: '' });
  const isClosed = a.closed.some((x) => x.year === String(year));
  const tbl = (rows) => `<table><tr><th>البند</th><th class="num">${esc(year)}</th>${a.hasPrev ? `<th class="num">${Number(year) - 1}</th>` : ''}</tr>
    ${rows.filter((r) => !(r.hideZero && !r.v && !r.prev)).map((r) => `<tr class="${r.total ? 'total' : r.bold ? 'sub' : ''}"><td style="${r.indent ? 'padding-inline-start:26px' : ''}">${r.bold ? '<b>' : ''}${esc(r.ar)}${r.bold ? '</b>' : ''} <span class="muted" style="font-size:11px">${esc(r.fi)}</span></td>
      <td class="num">${fmt(r.v)}</td>${a.hasPrev ? `<td class="num muted">${fmt(r.prev)}</td>` : ''}</tr>`).join('')}</table>`;
  const warn = [];
  if (a.deprPending) warn.push(`لم يُرحّل إهلاك ${year} بعد (${fmt(a.deprPending)} €). رحّله من تبويب «الأصول» قبل الإقفال.`);
  if (a.openMonths.length && !isClosed) warn.push(`أشهر غير مقفلة: ${a.openMonths.length} من 12. ستُقفل كلها عند إقفال السنة.`);
  if (!a.balanced) warn.push('الميزانية غير متوازنة!');
  body.innerHTML = `<div class="toolbar"><div><label>السنة المالية</label><input id="anYear" type="number" dir="ltr" value="${esc(year)}" style="width:110px"></div>
      ${isClosed ? '<span class="pill approved">مقفلة</span>' : '<span class="pill review">مفتوحة</span>'}
      <span class="muted">${a.vouchers.n} قيد في السنة</span></div>
    ${warn.map((w) => `<div class="msg warning">${esc(w)}</div>`).join('')}
    <div class="grid2" style="align-items:start">
      <div><h3 style="margin-top:0">حساب الأرباح والخسائر (Tuloslaskelma)</h3>${tbl(a.income)}</div>
      <div><h3 style="margin-top:0">الميزانية (Tase)</h3>${tbl(a.assets)}${tbl(a.liabilities)}</div>
    </div>
    <div class="card" style="margin-top:14px">
      <h3 style="margin-top:0">بيانات الإيضاحات والتوقيع</h3>
      <div class="grid3">
        <div><label>متوسط عدد الموظفين (فارغ = لا موظفين)</label><input data-x="staff" type="number" dir="ltr" value="${esc(extra.staff)}"></div>
        <div><label>مكان التوقيع</label><input data-x="place" dir="auto" value="${esc(extra.place)}" placeholder="Hyvinkää"></div>
        <div><label>الموقّع</label><input data-x="signer1" dir="auto" value="${esc(extra.signer1)}"></div>
      </div>
      <div style="margin-top:10px"><label>إيضاحات إضافية بالفنلندية (اختياري)</label><textarea data-x="notes" rows="2" dir="auto">${esc(extra.notes)}</textarea></div>
      <div class="actions"><button class="ghost" id="anPdf">حفظ القوائم PDF (بالفنلندية)</button><span class="sp"></span>
        ${isClosed ? '' : `<button class="bad" id="anClose" ${a.balanced ? '' : 'disabled'}>إقفال سنة ${esc(year)}</button>`}</div>
    </div>
    <div class="muted" style="margin-top:8px;font-size:12px">ملف PDF يحتوي: الغلاف، Tuloslaskelma، Tase مع السنة السابقة، Liitetiedot، صفحة التوقيع، و Tase-erittelyt. يُحفظ في «05_التقارير». القوائم بقالب الشركات الصغيرة (PMA 1753/2015) — راجعها قبل التقديم.</div>
    ${a.closed.length ? `<h3>السنوات المقفلة</h3><table><tr><th>السنة</th><th>تاريخ الإقفال</th><th>النتيجة €</th></tr>${a.closed.map((x) => `<tr><td class="num">${esc(x.year)}</td><td class="num">${esc(x.closed_at)}</td><td class="num">${fmt(x.result)}</td></tr>`).join('')}</table>` : ''}`;
  $('#anYear', body).onchange = (e) => { tabAnnual.year = e.target.value; render(); };
  body.oninput = (e) => { if (e.target.dataset.x) extra[e.target.dataset.x] = e.target.value; };
  body.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.id === 'anPdf') { b.disabled = true; const f = await api('annual:pdf', c.id, year, extra); toast('حُفظ: ' + f); b.disabled = false; }
      else if (b.id === 'anClose') {
        if (!confirm(`إقفال السنة ${year}؟ ستُقفل الأشهر الاثنا عشر، ولن يمكن الترحيل فيها إلا بفتح الفترات يدوياً.`)) return;
        b.disabled = true;
        const f = await api('annual:close', c.id, year, extra);
        toast('أُقفلت السنة وحُفظت القوائم: ' + f); render();
      }
    } catch (err) { b.disabled = false; fail(err); }
  };
}

// ----- المستندات -----
async function tabDocs(body, c) {
  const status = tabDocs.status || '';
  const docs = await api('docs:list', c.id, status || null);
  if (!body.isConnected) return;
  body.innerHTML = `<div class="toolbar"><div><label>الحالة</label><select id="stFilter"><option value="">الكل</option>${Object.entries(STATUS).map(([k, l]) => `<option value="${k}" ${status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
    ${docs.length ? `<table><tr><th>#</th><th>الملف</th><th>الحالة</th><th>النوع</th><th>الطرف</th><th>رقم الفاتورة</th><th>التاريخ</th><th>الإجمالي</th><th>المصدر</th></tr>
    ${docs.map((d) => `<tr data-docrow="${d.id}" data-status="${d.status}" style="cursor:pointer">
      <td>${d.id}</td><td>${esc(d.file_name || '—')}</td>
      <td><span class="pill ${d.status}">${STATUS[d.status] || d.status}</span>${d.reject_reason ? `<div class="muted" style="font-size:12px">${esc(d.reject_reason)}</div>` : ''}</td>
      <td>${esc(DOC_TYPES[d.doc.doc_type] || '—')}</td><td>${esc(d.doc.party?.name || '')}</td>
      <td class="num">${esc(d.doc.invoice_number || '')}</td><td>${esc(d.doc.invoice_date || '')}</td>
      <td class="num">${fmt(d.doc.totals?.gross)}</td><td>${d.source === 'manual' ? 'يدوي' : 'مجلد'}</td></tr>`).join('')}</table>`
    : '<div class="empty">لا توجد مستندات</div>'}`;
  $('#stFilter', body).onchange = (e) => { tabDocs.status = e.target.value; render(); };
}

// ----- القيود والفترات -----
async function tabJournal(body, c) {
  const from = tabJournal.from || today().slice(0, 4) + '-01-01', to = tabJournal.to || monthEnd();
  const [vs, locked] = await Promise.all([api('vouchers:list', c.id, from, to), api('periods:list', c.id)]);
  body.innerHTML = `<div class="toolbar">
      <div><label>من</label><input type="date" id="jf" value="${from}"></div><div><label>إلى</label><input type="date" id="jt" value="${to}"></div>
      <button id="jGo">عرض</button></div>
    ${vs.length ? vs.map((v) => `<details class="voucher"><summary><b class="num">#${v.number}</b><span>${esc(v.date)}</span><span class="sp">${esc(v.description || '')}</span>
      ${v.reversed_by ? '<span class="pill rejected">معكوس</span>' : v.reversal_of ? '<span class="pill review">قيد عكسي</span>' : `<button class="small ghost" data-reverse="${v.id}">عكس القيد</button>`}</summary>
      <table><tr><th>الحساب</th><th>الوصف</th><th>ALV</th><th>مدين</th><th>دائن</th></tr>
      ${v.lines.map((l) => `<tr><td>${esc(l.account)} ${esc(accName(l))}</td><td>${esc(l.description || '')}</td><td class="num">${l.vat_rate ?? ''}</td>
        <td class="num">${l.debit ? fmt(l.debit) : ''}</td><td class="num">${l.credit ? fmt(l.credit) : ''}</td></tr>`).join('')}</table></details>`).join('')
    : '<div class="empty">لا توجد قيود في هذه الفترة</div>'}
    <h3>قفل الفترات</h3>
    <div class="muted" style="margin-bottom:8px">أقفل الشهر بعد تقديم إقرار ALV. لا يمكن ترحيل أو عكس قيود بتاريخ داخل فترة مقفلة.</div>
    <div class="toolbar"><div><label>الشهر</label><input type="month" id="lockM" value="${today().slice(0, 7)}"></div><button id="lockBtn">قفل الشهر</button></div>
    ${locked.length ? `<table><tr><th>الفترة</th><th>تاريخ القفل</th><th></th></tr>${locked.map((p) => `<tr><td class="num">${esc(p.period)}</td><td>${esc(p.locked_at)}</td><td><button class="small ghost" data-unlock="${esc(p.period)}">فتح</button></td></tr>`).join('')}</table>` : ''}`;
  $('#jGo', body).onclick = () => { tabJournal.from = $('#jf', body).value; tabJournal.to = $('#jt', body).value; render(); };
  $('#lockBtn', body).onclick = async () => { try { await api('periods:lock', c.id, $('#lockM', body).value); toast('أُقفلت الفترة'); render(); } catch (e) { fail(e); } };
  if (!body.isConnected) return;
  body.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.reverse) {
        e.preventDefault();
        const v = await ask({ title: 'عكس القيد', html: '<div class="muted" style="margin-bottom:12px">سيُنشأ قيد عكسي ويعود المستند إلى المراجعة لتصحيحه وإعادة ترحيله.</div>', fields: [{ name: 'date', label: 'تاريخ القيد العكسي', type: 'date', value: today() }], ok: 'عكس', danger: true });
        if (!v) return;
        await api('vouchers:reverse', c.id, Number(b.dataset.reverse), v.date);
        toast('أُنشئ القيد العكسي'); await refreshSidebar(); render();
      } else if (b.dataset.unlock) {
        if (!confirm(`فتح الفترة ${b.dataset.unlock}؟ سيُسجَّل ذلك في السجل.`)) return;
        await api('periods:unlock', c.id, b.dataset.unlock); render();
      }
    } catch (err) { fail(err); }
  };
}

// ----- التقارير -----
const REPORTS = { tb: 'ميزان المراجعة', pl: 'الأرباح والخسائر (Tuloslaskelma)', bs: 'الميزانية (Tase)', vat: 'ملخص ALV للإقرار' };
async function tabReports(body, c) {
  const st = tabReports.st || (tabReports.st = { kind: 'vat', from: prevMonth()[0], to: prevMonth()[1] });
  body.innerHTML = `<div class="toolbar">
    <div><label>التقرير</label><select id="rk">${Object.entries(REPORTS).map(([k, l]) => `<option value="${k}" ${st.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div><label>من</label><input type="date" id="rf" value="${st.from}" ${st.kind === 'bs' ? 'disabled' : ''}></div>
    <div><label>${st.kind === 'bs' ? 'في تاريخ' : 'إلى'}</label><input type="date" id="rt" value="${st.to}"></div>
    <button id="rGo">عرض</button><button class="ghost" id="rCsv">حفظ CSV</button></div><div id="rOut"></div>`;
  const read = () => { st.kind = $('#rk', body).value; st.from = $('#rf', body).value; st.to = $('#rt', body).value; };
  $('#rk', body).onchange = () => { read(); render(); };
  $('#rGo', body).onclick = () => { read(); render(); };
  const d = await api('reports:get', c.id, st.kind, st.from, st.to);
  if (!body.isConnected) return;
  const rows = [];
  const out = $('#rOut', body);
  const acc = (r) => KJ_I18N.lang() === 'fi' ? `${r.number} ${esc(r.name_fi || r.name_ar)}` : `${r.number} ${esc(r.name_ar)} <span class="muted">${esc(r.name_fi)}</span>`;
  if (st.kind === 'tb') {
    rows.push(['الحساب', 'الاسم', 'مدين', 'دائن', 'الرصيد']);
    d.rows.forEach((r) => rows.push([r.number, r.name_ar, r.debit, r.credit, r.balance]));
    out.innerHTML = `<table><tr><th>الحساب</th><th>مدين</th><th>دائن</th><th>الرصيد</th></tr>${d.rows.map((r) => `<tr><td>${acc(r)}</td><td class="num">${fmt(r.debit)}</td><td class="num">${fmt(r.credit)}</td><td class="num">${fmt(r.balance)}</td></tr>`).join('')}
      <tr class="total"><td>المجموع ${d.balanced ? '✓ متوازن' : '✗ غير متوازن'}</td><td class="num">${fmt(d.totals.debit)}</td><td class="num">${fmt(d.totals.credit)}</td><td></td></tr></table>`;
  } else if (st.kind === 'pl') {
    rows.push(['البند', 'المبلغ']);
    const sec = (title, list, total) => { rows.push([title, '']); list.forEach((r) => rows.push([`${r.number} ${accName(r)}`, r.amount])); rows.push(['مجموع ' + title, total]);
      return `<tr class="sub"><td colspan="2"><b>${title}</b></td></tr>${list.map((r) => `<tr><td>${acc(r)}</td><td class="num">${fmt(r.amount)}</td></tr>`).join('')}<tr class="total"><td>مجموع ${title}</td><td class="num">${fmt(total)}</td></tr>`; };
    rows.push(['النتيجة', d.result]);
    out.innerHTML = `<table><tr><th>البند</th><th>المبلغ €</th></tr>${sec('الإيرادات', d.revenue, d.totalRevenue)}${sec('المصروفات', d.expenses, d.totalExpenses)}
      <tr class="total"><td>${d.result >= 0 ? 'الربح' : 'الخسارة'} (Tilikauden tulos)</td><td class="num">${fmt(d.result)}</td></tr></table>`;
  } else if (st.kind === 'bs') {
    rows.push(['البند', 'المبلغ']);
    const sec = (title, list) => { list.forEach((r) => rows.push([`${r.number} ${accName(r)}`, r.amount])); return `<tr class="sub"><td colspan="2"><b>${title}</b></td></tr>${list.map((r) => `<tr><td>${acc(r)}</td><td class="num">${fmt(r.amount)}</td></tr>`).join('')}`; };
    out.innerHTML = `<table><tr><th>البند</th><th>المبلغ €</th></tr>${sec('الأصول (Vastaavaa)', d.assets)}<tr class="total"><td>مجموع الأصول</td><td class="num">${fmt(d.totalAssets)}</td></tr>
      ${sec('حقوق الملكية', d.equity)}<tr><td>نتيجة الفترة</td><td class="num">${fmt(d.periodResult)}</td></tr>${sec('الخصوم', d.liabilities)}
      <tr class="total"><td>مجموع الخصوم وحقوق الملكية (Vastattavaa) ${d.balanced ? '✓' : '✗'}</td><td class="num">${fmt(d.totalLiabilities + d.totalEquity)}</td></tr></table>`;
  } else {
    rows.push(['البند', 'الأساس', 'الضريبة']);
    d.sales.forEach((r) => rows.push([`مبيعات ${r.rate}%`, r.base, r.tax]));
    rows.push(['الضريبة القابلة للخصم', '', d.deductibleTax], ['الضريبة المستحقة الدفع', '', d.payable]);
    out.innerHTML = `<table><tr><th>البند (OmaVero)</th><th>الأساس €</th><th>الضريبة €</th></tr>
      <tr class="sub"><td colspan="3"><b>ضريبة المبيعات المحلية حسب النسبة (Vero kotimaan myynnistä verokannoittain)</b></td></tr>
      ${d.sales.map((r) => `<tr><td>${r.rate} %</td><td class="num">${fmt(r.base)}</td><td class="num">${fmt(r.tax)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">لا مبيعات</td></tr>'}
      <tr class="total"><td>مجموع ضريبة المبيعات</td><td></td><td class="num">${fmt(d.outputTax)}</td></tr>
      <tr><td>الضريبة القابلة للخصم للفترة (Verokauden vähennettävä vero)</td><td></td><td class="num">${fmt(d.deductibleTax)}</td></tr>
      <tr class="total"><td>${d.payable >= 0 ? 'الضريبة المستحقة الدفع (Maksettava vero)' : 'ضريبة مستردة (Palautukseen oikeuttava vero)'}</td><td></td><td class="num">${fmt(Math.abs(d.payable))}</td></tr></table>
      <div class="muted" style="margin-top:8px">انقل هذه الأرقام إلى إقرار ALV في OmaVero، ثم أقفل الفترة من تبويب «القيود والفترات».</div>`;
  }
  $('#rCsv', body).onclick = async () => {
    try { const f = await api('reports:saveCsv', c.id, `${st.kind}_${st.from}_${st.to}`, rows); toast('حُفظ في ' + f); } catch (e) { fail(e); }
  };
}

// ----- دليل الحسابات -----
async function tabAccounts(body, c) {
  const list = S.accounts[c.id];
  body.innerHTML = `<div class="toolbar"><button data-act="acc-new">+ حساب</button><span class="muted">اضغط على حساب لتعديله</span></div>
    <table><tr><th>الرقم</th><th>بالعربية</th><th>بالفنلندية</th><th>النوع</th><th>ALV قابلة للخصم</th><th>نشط</th></tr>
    ${list.map((a) => `<tr data-acc="${a.number}" style="cursor:pointer"><td class="num">${a.number}</td><td class="notr">${esc(a.name_ar)}</td><td>${esc(a.name_fi)}</td><td>${ACC_TYPES[a.type]}</td><td>${a.vat_deductible ? 'نعم' : 'لا'}</td><td>${a.active ? 'نعم' : 'لا'}</td></tr>`).join('')}</table>`;
}
async function editAccount(c, a = {}) {
  const v = await ask({ title: a.number ? 'تعديل حساب' : 'حساب جديد', fields: [
    { name: 'number', label: 'رقم الحساب', value: a.number || '' },
    { name: 'name_ar', label: 'الاسم بالعربية', value: a.name_ar || '' },
    { name: 'name_fi', label: 'الاسم بالفنلندية', value: a.name_fi || '' },
    { name: 'type', label: 'النوع', type: 'select', value: a.type || 'expense', options: Object.entries(ACC_TYPES) },
    { name: 'vat_deductible', label: 'ضريبة المشتريات قابلة للخصم', type: 'checkbox', value: a.vat_deductible !== 0 },
    { name: 'active', label: 'نشط', type: 'checkbox', value: a.active !== 0 },
  ] });
  if (!v) return;
  await api('accounts:save', c.id, { ...v, active: v.active ? 1 : 0 });
  toast('حُفظ الحساب'); render();
}

// ----- السجل -----
async function tabAudit(body, c) {
  const list = await api('audit:list', c.id);
  if (!body.isConnected) return;
  const ACT = { received: 'استلام', edit: 'تعديل', approve: 'موافقة وترحيل', reject: 'رفض', reverse: 'قيد عكسي', manual_create: 'إدخال يدوي', lock_period: 'قفل فترة', unlock_period: 'فتح فترة', auto_reject_duplicate: 'رفض آلي (مكرر)', account_save: 'حفظ حساب', payroll_run: 'ترحيل راتب', payroll_cancel: 'إلغاء قسيمة', employee_save: 'حفظ موظف', payslip_email: 'إرسال قسيمة', payroll_settings: 'نسب الرواتب' };
  body.innerHTML = `<div class="muted" style="margin-bottom:10px">كل إضافة وتعديل وموافقة ورفض مسجلة هنا ولا يمكن حذفها.</div>
    <table><tr><th>الوقت</th><th>المستخدم</th><th>الإجراء</th><th>العنصر</th><th>التفاصيل</th></tr>
    ${list.map((a) => `<tr><td class="num">${esc(a.ts)}</td><td class="num notr">${esc(a.user || '')}</td><td>${esc(ACT[a.action] || a.action)}</td><td>${esc(a.entity || '')} ${a.entity_id ?? ''}</td>
      <td style="font-size:12px;max-width:520px;word-break:break-word" class="muted">${esc((a.after_json || '').slice(0, 220))}</td></tr>`).join('')}</table>`;
}

// ----- بيانات العميل -----
function clientFields(c = {}) {
  return [
    { name: 'name', label: 'اسم الشركة / المحل', value: c.name || '' },
    { name: 'y_tunnus', label: 'Y-tunnus', value: c.y_tunnus || '', placeholder: '1234567-8' },
    { name: 'legal_form', label: 'الشكل القانوني', type: 'select', value: c.legal_form || 'Oy', options: LEGAL.map((l) => [l, l]) },
    { name: 'vat_period', label: 'فترة إقرار ALV', type: 'select', value: c.vat_period || 'month', options: Object.entries(PERIODS) },
    { name: 'contact_name', label: 'اسم الشخص المسؤول (للرسائل)', value: c.contact_name || '' },
    { name: 'emails', label: 'إيميلات العميل، افصل بفاصلة. ‎@domain.fi يقبل كل عناوين النطاق', value: c.emails || '', placeholder: 'omistaja@firma.fi, @firma.fi' },
    { name: 'language', label: 'لغة رسائل المطالبة', type: 'select', value: c.language || 'fi', options: Object.entries(LANGS) },
    { name: 'doc_deadline_day', label: 'آخر يوم لتسليم أوراق الشهر', type: 'number', value: c.doc_deadline_day || 5 },
    { name: 'auto_chase', label: 'مطالبة تلقائية بعد الموعد (كل 3 أيام، 3 مرات كحد أقصى)', type: 'checkbox', value: !!c.auto_chase },
    { name: 'address', label: 'العنوان (يظهر في فواتير المبيعات)', type: 'textarea', value: c.address || '' },
    { name: 'iban', label: 'IBAN حساب العميل (لفواتير المبيعات)', value: c.iban || '', placeholder: 'FI21 1234 5600 0007 85' },
    { name: 'bic', label: 'BIC', value: c.bic || '' },
    { name: 'payment_days', label: 'مدة الدفع بالأيام', type: 'number', value: c.payment_days || 14 },
    { name: 'invoice_start', label: 'أول رقم لفواتير المبيعات', type: 'number', value: c.invoice_start || 1000 },
  ];
}
async function tabInfo(body, c) {
  body.innerHTML = `<div class="card" style="max-width:560px"><div class="kv"><span>الاسم</span><b>${esc(c.name)}</b></div>
    <div class="kv"><span>Y-tunnus</span><span class="num">${esc(c.y_tunnus || '—')}</span></div>
    <div class="kv"><span>الشكل القانوني</span><span>${esc(c.legal_form)}</span></div>
    <div class="kv"><span>فترة ALV</span><span>${PERIODS[c.vat_period]}</span></div>
    <div class="kv"><span>مجلد الوارد</span><span>01_الوارد/${esc(c.folder)}</span></div>
    <div class="kv"><span>آخر يوم للأوراق</span><span>${c.doc_deadline_day} من كل شهر</span></div>
    <div class="kv"><span>المسؤول</span><span>${esc(c.contact_name || '—')}</span></div>
    <div class="kv"><span>الإيميلات</span><span class="num">${esc(c.emails || '—')}</span></div>
    <div class="kv"><span>لغة الرسائل</span><span>${LANGS[c.language] || '—'}</span></div>
    <div class="kv"><span>مطالبة تلقائية</span><span>${c.auto_chase ? 'مفعّلة' : 'متوقفة'}</span></div>
    <div class="kv"><span>العنوان</span><span>${esc(c.address || '—')}</span></div>
    <div class="kv"><span>IBAN</span><span class="num">${esc(c.iban || '—')}</span></div>
    <div class="kv"><span>مدة الدفع</span><span>${c.payment_days || 14} يوماً</span></div>
    <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap"><button data-act="edit-client">تعديل</button><button class="ghost" data-act="open-inbox">فتح مجلد الوارد</button><button class="ghost" id="qrCard">بطاقة الإرسال (QR) للعميل</button></div></div>
    <div class="muted" style="margin-top:8px;font-size:12px">البطاقة PDF بلغة العميل، فيها إيميل الفواتير ورمز QR. يصوّر العميل الرمز بهاتفه فتفتح رسالة جاهزة يرفق بها صورة الإيصال.</div>`;
  $('#qrCard', body).onclick = async () => { try { await api('client:card', c.id); toast('أُنشئت البطاقة في «05_التقارير»'); } catch (e) { fail(e); } };
}

// ===== الإعدادات =====
async function openSettings() {
  const s = await api('settings:get');
  const v = await ask({
    title: 'الإعدادات',
    html: `<div class="muted" style="margin-bottom:12px">مفتاح Claude API الخاص بك (من console.anthropic.com). يُحفظ مشفّراً على هذا الجهاز${s.safeStorage ? ' عبر خزنة Windows' : ''}. تكلفة القراءة تُدفع من حسابك لدى Anthropic.</div>`,
    fields: [
      { name: 'apiKey', label: s.hasKey ? 'مفتاح API (محفوظ — اتركه فارغاً للإبقاء عليه)' : 'مفتاح API', type: 'password', placeholder: 'sk-ant-...' },
      { name: 'model', label: 'النموذج', value: s.model },
      { name: 'clearKey', label: 'حذف المفتاح المحفوظ', type: 'checkbox', value: false },
    ],
  });
  if (!v) return;
  const payload = { model: v.model };
  if (v.clearKey) payload.apiKey = '';
  else if (v.apiKey) payload.apiKey = v.apiKey;
  await api('settings:set', payload);
  toast('حُفظت الإعدادات');
}

// ===== الاسترجاع من نسخة احتياطية =====
async function openRestore() {
  const list = await api('backup:list');
  if (!list.length) return toast('لا توجد نسخ احتياطية بعد. تُنشأ نسخة عند أول فتح في كل يوم.');
  const v = await ask({
    title: 'الاسترجاع من نسخة احتياطية',
    html: '<div class="msg warning">ستعود كل البيانات إلى حالتها في التاريخ المختار. البيانات الحالية لا تُحذف، بل تُنقل إلى مجلد جانبي احتياطاً. ستحتاج كلمة المرور التي كانت مستخدمة في ذلك التاريخ.</div>',
    fields: [{ name: 'date', label: 'التاريخ', type: 'select', value: list[0].date, options: list.map((b) => [b.date, `${b.date} — ${b.clients} عميل`]) }],
    ok: 'استرجاع', danger: true,
  });
  if (!v) return;
  if (!confirm(`استرجاع نسخة ${v.date}؟`)) return;
  await api('backup:restore', v.date);
  S.view = 'dashboard'; S.dirty = false;
  toast('تم الاسترجاع. ادخل بكلمة المرور');
  boot();
}


// ----- المساعد الذكي -----
const CHATS = {};
async function tabAssistant(body, c) {
  const chat = (CHATS[c.id] ||= []);
  const examples = ['كم كانت المبيعات والمصروفات في الشهر الماضي؟', 'ما أكبر 5 مورّدين هذه السنة؟', 'كم ضريبة القيمة المضافة المستحقة لهذا الربع؟', 'هل يوجد مورّد ارتفعت فواتيره مؤخراً؟', 'ما الفواتير غير المدفوعة والمتأخرة؟'];
  body.innerHTML = `<div class="card" style="max-width:900px">
    <div class="muted" style="margin-bottom:10px">اسأل عن دفاتر ${esc(c.name)}. يرسل التطبيق للذكاء الاصطناعي أرقاماً مجمّعة فقط (أرصدة شهرية، مورّدين، فواتير مفتوحة)، لا الملفات. تُحسب كل إجابة في الاستهلاك.</div>
    <div id="chatLog">${chat.map((m) => `<div class="q">${esc(m.q)}</div><div class="a">${esc(m.a)}</div>`).join('') || `<div class="muted">أمثلة:</div><div style="display:flex;flex-wrap:wrap;gap:6px;margin:8px 0">${examples.map((x) => `<button class="small ghost" data-ex="${esc(x)}">${esc(x)}</button>`).join('')}</div>`}</div>
    <div style="display:flex;gap:8px;margin-top:12px"><textarea id="askQ" rows="2" dir="auto" placeholder="اكتب سؤالك..."></textarea><button id="askBtn">اسأل</button></div>
    ${chat.length ? '<button class="small ghost" id="clearChat" style="margin-top:8px">محادثة جديدة</button>' : ''}
  </div>`;
  const send = async (q) => {
    if (!q.trim()) return;
    const btn = $('#askBtn', body);
    btn.disabled = true; btn.textContent = 'يفكر...';
    try {
      const r = await api('assistant:ask', c.id, q, chat);
      chat.push({ q, a: r.answer });
      render();
    } catch (e) { fail(e); btn.disabled = false; btn.textContent = 'اسأل'; }
  };
  $('#askBtn', body).onclick = () => send($('#askQ', body).value);
  $('#askQ', body).onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(e.target.value); } };
  body.onclick = (e) => {
    const ex = e.target.closest('[data-ex]');
    if (ex) send(ex.dataset.ex);
    if (e.target.id === 'clearChat') { CHATS[c.id] = []; render(); }
  };
}

// ===== صفحة الترخيص =====
async function renderLicense(main) {
  const st = await api('license:status');
  const L = st.license;
  main.innerHTML = `<h2>الترخيص</h2>
    <div class="card" style="max-width:720px">
      ${st.mode === 'trial' ? `<div class="msg info">فترة تجربة: بقي <b>${st.daysLeft}</b> يوماً من ${st.trialDays}. كل الميزات متاحة.</div>` : ''}
      ${st.mode === 'licensed' ? `<div class="msg info" style="background:var(--good-soft);color:var(--good)">مرخّص ✓ — خطة <b>${esc(st.plans[st.plan].ar)}</b>${L.name ? ' — ' + esc(L.name) : ''}</div>
        <div class="kv"><span>الحد الأقصى للعملاء</span><span>${st.maxClients ?? 'بلا حد'}</span></div>
        <div class="kv"><span>ينتهي</span><span class="num">${esc(L.expires || 'لا ينتهي')}${st.daysLeft != null ? ` (${st.daysLeft} يوماً)` : ''}</span></div>
        <div class="kv"><span>رقم الترخيص</span><span class="num">${esc(L.id)}</span></div>` : ''}
      ${st.mode === 'expired' ? '<div class="msg error">انتهت فترة التجربة أو الترخيص. الترحيل وإصدار الفواتير وإضافة العملاء متوقفة، أما العرض والتقارير والتصدير فمتاحة دائماً.</div>' : ''}
      ${st.mode === 'invalid' ? `<div class="msg error">${esc(st.error)}</div>` : ''}
      <label style="margin-top:12px">مفتاح الترخيص</label>
      <textarea id="licKey" rows="3" dir="ltr" placeholder="KJR1-..."></textarea>
      <div style="margin-top:10px"><button id="licBtn">تفعيل</button></div>
      <h3>الخطط</h3>
      <table><tr><th>الخطة</th><th>عدد العملاء</th></tr>${Object.entries(st.plans).map(([k, p]) => `<tr><td>${esc(p.ar)}</td><td>${p.maxClients ?? 'بلا حد'}</td></tr>`).join('')}</table>
    </div>`;
  $('#licBtn', main).onclick = async () => {
    try { const l = await api('license:activate', $('#licKey', main).value); toast(`فُعّل الترخيص: ${l.plan}`); await refreshSidebar(); await refreshOwnerNav(); render(); } catch (e) { fail(e); }
  };
  await updateCard(main);
  refreshOwnerNav();
}

// ===== صفحة الإيميل =====
async function renderEmail(main) {
  const [e, log] = await Promise.all([api('email:getConfig'), api('email:log')]);
  const c = e.config;
  main.innerHTML = `<h2>الإيميل</h2>
    <div class="card" style="max-width:720px">
      <div class="muted" style="margin-bottom:10px">صندوق بريد مخصص للفواتير. يُسحب كل 5 دقائق، والمرفقات تذهب لمجلد العميل حسب عنوان المرسل.
      Gmail: فعّل التحقق بخطوتين ثم أنشئ «App password».</div>
      <div class="seg" style="display:flex;gap:16px;margin-bottom:12px">
        <label class="check" style="margin:0"><input type="radio" name="e_auth" value="password" ${c.auth !== 'ms' ? 'checked' : ''}> Gmail / كلمة مرور</label>
        <label class="check" style="margin:0"><input type="radio" name="e_auth" value="ms" ${c.auth === 'ms' ? 'checked' : ''}> Microsoft 365 / Outlook</label>
      </div>
      <div id="e_msBox" class="${c.auth === 'ms' ? '' : 'hidden'}" style="margin-bottom:12px">
        <div class="msg info" style="font-size:12.5px;line-height:1.7">
          <b>إعداد لمرة واحدة في Azure:</b><br>
          1) سجّل تطبيقاً في Azure (App registrations) — زر «فتح Azure» تحت.<br>
          2) Authentication: فعّل «Allow public client flows».<br>
          3) API permissions: أضف IMAP.AccessAsUser.All و SMTP.Send.<br>
          4) انسخ Application (client) ID والصقه هنا.</div>
        <div class="grid2">
          <div><label>Client ID</label><input id="e_ms_id" dir="ltr" value="${esc(c.ms_client_id || '')}" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"></div>
          <div><label>Tenant (اختياري)</label><input id="e_ms_tenant" dir="ltr" value="${esc(c.ms_tenant || 'common')}"></div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;align-items:center">
          <button id="e_ms_login" type="button">تسجيل الدخول بحساب Microsoft</button>
          <button class="ghost small" id="e_ms_azure" type="button">فتح Azure</button>
          ${e.msConnected ? `<span class="pill approved">مربوط: ${esc(c.user || '')}</span><button class="bad small" id="e_ms_out" type="button">فصل الحساب</button>` : '<span class="pill review">غير مربوط</span>'}
        </div>
      </div>
      <div class="grid2" id="e_pwBox" ${c.auth === 'ms' ? 'style="display:none"' : ''}>
        <div><label>كلمة المرور / App password ${e.hasPass ? '(محفوظة)' : '(غير محفوظة)'}</label>
          <div style="display:flex;gap:6px"><input id="e_pass" type="password" dir="ltr" autocomplete="off" placeholder="${e.hasPass ? 'اكتب الجديدة لاستبدال المحفوظة' : '16 حرفاً من Google'}">
          <button class="small ghost" id="e_show" type="button">إظهار</button></div>
          <div id="e_passWarn" class="err"></div></div>
        <div><label>خادم IMAP (الاستلام)</label><input id="e_imap" value="${esc(c.imap_host || '')}" placeholder="imap.gmail.com"></div>
        <div><label>منفذ IMAP</label><input id="e_imap_port" type="number" value="${c.imap_port || 993}"></div>
        <div><label>خادم SMTP (الإرسال)</label><input id="e_smtp" value="${esc(c.smtp_host || '')}" placeholder="smtp.gmail.com"></div>
        <div><label>منفذ SMTP</label><input id="e_smtp_port" type="number" value="${c.smtp_port || 465}"></div>
      </div>
      <div class="grid2" style="margin-top:8px">
        <div><label>عنوان الإيميل (اسم المستخدم)</label><input id="e_user" dir="ltr" value="${esc(c.user || '')}" placeholder="laskut@toimisto.fi"></div>
        <div><label>اسم المرسل (يظهر في التوقيع)</label><input id="e_from" value="${esc(c.from_name || '')}" placeholder="Tilitoimisto ..."></div>
        <div><label>المجلد</label><input id="e_box" value="${esc(c.mailbox || 'INBOX')}"></div>
      </div>
      <div class="check" style="margin:12px 0 4px"><input type="checkbox" id="e_on" ${c.enabled ? 'checked' : ''}><label for="e_on" style="margin:0">سحب تلقائي كل 5 دقائق</label></div>
      <div class="check" style="margin:4px 0 12px"><input type="checkbox" id="e_unknown" ${c.accept_unknown ? 'checked' : ''}><label for="e_unknown" style="margin:0">الصندوق مخصص للفواتير فقط: اقبل مرفقات المرسلين غير المعروفين أيضاً (تذهب إلى _عام)</label></div>
      <div class="muted" style="font-size:12px;margin-bottom:10px">بدون هذا الخيار يقرأ التطبيق رسائل إيميلات عملائك فقط، ويترك بقية بريدك كما هو.</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button id="e_save">حفظ</button><button class="ghost" id="e_test">اختبار الاتصال</button><button class="ghost" id="e_poll">سحب الآن</button>
        <button class="ghost" id="e_gmail" type="button" ${c.auth === 'ms' ? 'style="display:none"' : ''}>ملء إعدادات Gmail</button>${e.hasPass ? '<button class="bad" id="e_clear" type="button">حذف كلمة المرور المحفوظة</button>' : ''}</div>
      <div id="e_msg" class="msgs">${e.lastError ? `<div class="msg error">آخر خطأ: ${esc(e.lastError)}</div>` : ''}${e.lastRun ? `<div class="muted">آخر سحب: ${esc(e.lastRun.slice(0, 16).replace('T', ' '))}</div>` : ''}</div>
    </div>
    <h3>آخر الرسائل المستلمة</h3>
    ${log.length ? `<table><tr><th>الوقت</th><th>المرسل</th><th>الموضوع</th><th>العميل</th><th>الملفات</th></tr>${log.map((m) => {
      const cl = S.clients.find((x) => x.id === m.client_id);
      return `<tr><td class="num">${esc(m.received_at)}</td><td class="num">${esc(m.from_addr)}</td><td>${esc(m.subject)}</td><td>${cl ? esc(cl.name) : '<span class="muted">غير معروف ← _عام</span>'}</td><td>${esc(JSON.parse(m.files || '[]').join('، ') || m.note || '')}</td></tr>`;
    }).join('')}</table>` : '<div class="empty">لم تُستلم رسائل بعد</div>'}`;
  const val = (id) => $('#' + id).value;
  const authMode = () => (document.querySelector('input[name="e_auth"]:checked') || {}).value || 'password';
  document.querySelectorAll('input[name="e_auth"]').forEach((r) => { r.onchange = () => { const ms = authMode() === 'ms'; $('#e_msBox').classList.toggle('hidden', !ms); $('#e_pwBox').style.display = ms ? 'none' : ''; }; });
  const save = () => api('email:setConfig', { auth: authMode(), ms_client_id: val('e_ms_id'), ms_tenant: val('e_ms_tenant'), user: val('e_user'), imap_host: val('e_imap'), imap_port: val('e_imap_port'), smtp_host: val('e_smtp'), smtp_port: val('e_smtp_port'), from_name: val('e_from'), mailbox: val('e_box'), enabled: $('#e_on').checked, accept_unknown: $('#e_unknown').checked }, val('e_pass'));
  $('#e_show').onclick = () => { const p = $('#e_pass'); p.type = p.type === 'password' ? 'text' : 'password'; $('#e_show').textContent = p.type === 'password' ? 'إظهار' : 'إخفاء'; };
  $('#e_pass').oninput = () => { $('#e_passWarn').textContent = /[^\x20-\x7e]/.test(val('e_pass')) ? 'تحذير: فيها حروف غير إنجليزية — بدّل لغة لوحة المفاتيح إلى ENG' : ''; };
  $('#e_gmail').onclick = () => { $('#e_imap').value = 'imap.gmail.com'; $('#e_imap_port').value = 993; $('#e_smtp').value = 'smtp.gmail.com'; $('#e_smtp_port').value = 465; toast('مُلئت إعدادات Gmail. اضغط حفظ'); };
  if ($('#e_clear')) $('#e_clear').onclick = async () => { if (!confirm('حذف كلمة مرور الإيميل المحفوظة؟')) return; await api('email:clearPass'); toast('حُذفت كلمة المرور'); render(); };
  $('#e_save').onclick = async () => { try { await save(); toast('حُفظت إعدادات الإيميل'); render(); } catch (err) { fail(err); } };
  $('#e_ms_azure').onclick = () => api('shell:openUrl', 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade');
  if ($('#e_ms_out')) $('#e_ms_out').onclick = async () => { if (!confirm('فصل حساب Microsoft؟')) return; await api('email:msDisconnect'); toast('فُصل الحساب'); render(); };
  $('#e_ms_login').onclick = async () => {
    try {
      const info = await api('email:msStart', val('e_ms_id'), val('e_ms_tenant'));
      const box = $('#e_msg');
      box.innerHTML = `<div class="msg info">1) افتح الصفحة: <b dir="ltr">${esc(info.verification_uri)}</b><br>2) اكتب الرمز: <b dir="ltr" style="font-size:20px;letter-spacing:2px" class="notr">${esc(info.user_code)}</b><br>3) سجّل الدخول بإيميل الفواتير ووافق. التطبيق ينتظر...</div>
        <div style="display:flex;gap:8px;margin-top:6px"><button class="small" id="e_ms_open" type="button">فتح الصفحة ونسخ الرمز</button><button class="small ghost" id="e_ms_cancel" type="button">إلغاء</button></div>`;
      $('#e_ms_open').onclick = () => { try { navigator.clipboard.writeText(info.user_code); } catch (_) {} api('shell:openUrl', info.verification_uri).catch(fail); };
      $('#e_ms_cancel').onclick = () => api('email:msCancel');
      const r = await api('email:msWait');
      toast('رُبط حساب Microsoft: ' + (r.user || ''));
      render();
    } catch (err) { fail(err); }
  };
  $('#e_test').onclick = async () => {
    try { await save(); $('#e_msg').innerHTML = '<div class="muted">جارٍ الاختبار...</div>'; const r = await api('email:test');
      $('#e_msg').innerHTML = `<div class="msg ${r.imap === 'يعمل' ? 'info' : 'error'}">الاستلام (IMAP): ${esc(r.imap)}</div><div class="msg ${r.smtp === 'يعمل' ? 'info' : 'error'}">الإرسال (SMTP): ${esc(r.smtp)}</div>`;
    } catch (err) { fail(err); }
  };
  $('#e_poll').onclick = async () => {
    try {
      const r = await api('email:poll');
      toast(r.skipped === true ? 'الإعدادات غير مكتملة' : `${r.messages} رسالة من عملائك، ${r.files} ملف${r.skipped ? ` — تُركت ${r.skipped} رسالة أخرى دون لمس` : ''}`);
      render();
    } catch (err) { fail(err); render(); }
  };
}

// ----- البنك -----
async function tabBank(body, c) {
  const st = tabBank.status ?? 'open';
  const [txs, sug] = await Promise.all([api('bank:list', c.id, st || null), api('bank:suggest', c.id)]);
  const byTx = Object.fromEntries(sug.map((x) => [x.txId, x]));
  const sure = sug.filter((x) => x.sure);
  body.innerHTML = `<div class="toolbar"><button data-act="bank-import">استيراد كشف حساب (CSV أو camt.053)</button>
      <div><label>الحالة</label><select id="txSt"><option value="open" ${st === 'open' ? 'selected' : ''}>المفتوحة</option><option value="" ${st === '' ? 'selected' : ''}>الكل</option></select></div>
      ${sure.length ? `<button class="good" id="acceptSure">تأكيد ${sure.length} مطابقة مؤكدة</button>` : ''}</div>
    ${txs.length ? `<table><tr><th>التاريخ</th><th>المبلغ €</th><th>الطرف</th><th>المرجع / الرسالة</th><th>المطابقة المقترحة</th><th>الحالة</th><th></th></tr>
    ${txs.map((t) => { const m = byTx[t.id]; return `<tr>
      <td class="num">${esc(t.date)}</td><td class="num" style="color:${t.amount < 0 ? 'var(--bad)' : 'var(--good)'}">${fmt(t.amount)}</td>
      <td>${esc(t.counterparty || '')}</td><td class="muted" style="font-size:12px">${esc([t.reference, t.message].filter(Boolean).join(' · '))}${t.note ? `<div>${esc(t.note)}</div>` : ''}</td>
      <td>${m ? `<b>${esc(m.party || '')}</b> ${esc(m.invoice || '')}<div class="muted" style="font-size:12px">${esc(m.why.join('، '))}</div>` : ''}</td>
      <td><span class="pill ${TX[t.status][0]}">${TX[t.status][1]}</span></td>
      <td style="white-space:nowrap">${t.status === 'open' ? `${m ? `<button class="small good" data-match="${t.id}:${m.docId}">تأكيد</button> ` : ''}<button class="small ghost" data-direct="${t.id}">ترحيل مباشر</button> <button class="small ghost" data-ignore="${t.id}">تجاهل</button>` : ''}</td></tr>`; }).join('')}</table>`
    : `<div class="empty">${st === 'open' ? 'لا حركات مفتوحة. استورد كشف الحساب من موقع البنك (CSV أو XML).' : 'لا حركات'}</div>`}
    <div class="muted" style="margin-top:8px;font-size:12px">المطابقة تُنشئ قيد السداد أو التحصيل. «ترحيل مباشر» لحركات بلا فاتورة مثل رسوم البنك. لا يُرحّل شيء دون تأكيدك.</div>`;
  $('#txSt', body).onchange = (e) => { tabBank.status = e.target.value; render(); };
  if ($('#acceptSure', body)) $('#acceptSure', body).onclick = async () => {
    try { for (const m of sure) await api('bank:confirm', c.id, m.txId, m.docId); toast(`أُكّدت ${sure.length} مطابقة`); render(); } catch (err) { fail(err); render(); }
  };
  if (!body.isConnected) return;
  body.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.match) { const [tx, doc] = b.dataset.match.split(':').map(Number); await api('bank:confirm', c.id, tx, doc); toast('أُنشئ قيد السداد'); render(); }
      else if (b.dataset.direct) {
        const accs = S.accounts[c.id].filter((a) => a.active && !['1910'].includes(a.number)).map((a) => [a.number, `${a.number} ${accName(a)}`]);
        const v = await ask({ title: 'ترحيل مباشر', fields: [{ name: 'account', label: 'الحساب المقابل للبنك', type: 'select', value: '7650', options: accs }, { name: 'note', label: 'ملاحظة' }], ok: 'ترحيل' });
        if (!v) return;
        await api('bank:postDirect', c.id, Number(b.dataset.direct), v.account, v.note); toast('رُحّلت الحركة'); render();
      } else if (b.dataset.ignore) {
        const v = await ask({ title: 'تجاهل الحركة', fields: [{ name: 'note', label: 'السبب (مثلاً: تحويل بين حسابات الشركة)' }], ok: 'تجاهل' });
        if (!v) return;
        await api('bank:ignore', c.id, Number(b.dataset.ignore), v.note); render();
      }
    } catch (err) { fail(err); }
  };
}

// ----- النواقص والمطالبة -----
async function tabFollowup(body, c) {
  const [m, alerts] = await Promise.all([api('followup:missing', c.id), api('insights:anomalies', c.id)]);
  if (!body.isConnected) return;
  body.innerHTML = `<div class="card" style="margin-bottom:14px">
      <div class="kv"><span>الشهر المطلوب</span><b class="num">${esc(m.target)}</b></div>
      <div class="kv"><span>آخر موعد لتسليم الأوراق</span><span class="num">${esc(m.deadline)}</span></div>
      <div class="kv"><span>الحالة</span><span>${!m.items.length ? '<span class="pill approved">مكتمل</span>' : m.overdue ? '<span class="pill rejected">متأخر</span>' : '<span class="pill review">قبل الموعد</span>'}</span></div>
      <div class="kv"><span>المطالبات المرسلة لهذا الشهر</span><span>${m.chases.length}</span></div></div>
    <h3>الناقص (${m.items.length})</h3>
    ${m.items.length ? `<table>${m.items.map((i) => `<tr><td>${esc(KJ_I18N.lang() === 'fi' ? (i.text_fi || i.text_ar) : i.text_ar)}</td></tr>`).join('')}</table>
      <div style="margin-top:12px"><button data-act="chase">تجهيز رسالة مطالبة</button></div>` : '<div class="empty">لا شيء ناقص حالياً</div>'}
    ${m.chases.length ? `<h3>سجل المطالبات</h3><table><tr><th>الوقت</th><th>المستوى</th><th>إلى</th><th>الموضوع</th><th>النوع</th></tr>${m.chases.map((x) => `<tr><td class="num">${esc(x.ts)}</td><td>${x.level}</td><td class="num">${esc(x.to_addr)}</td><td>${esc(x.subject)}</td><td>${x.auto ? 'تلقائي' : 'يدوي'}</td></tr>`).join('')}</table>` : ''}
    <div class="muted" style="margin-top:10px;font-size:12px">يُكتشف الناقص من: مورّدين تصل فواتيرهم شهرياً، فجوات أرقام فواتير المبيعات، وحركات البنك بلا مستند.</div>
    <h3>تنبيهات آخر 90 يوماً</h3>
    ${alerts.length ? `<table><tr><th>التاريخ</th><th>المورّد</th><th>المبلغ €</th><th>التنبيه</th></tr>${alerts.map((a) => `<tr><td class="num">${esc(a.date)}</td><td>${esc(a.party)}</td><td class="num">${fmt(a.gross)}</td><td><span class="pill ${a.level === 'warning' ? 'rejected' : 'review'}">${a.kind === 'possible_duplicate' ? 'مكرر محتمل' : a.kind === 'high_amount' ? 'مبلغ مرتفع' : 'مورّد جديد'}</span> <span style="font-size:12px">${esc(a.text)}</span></td></tr>`).join('')}</table>` : '<div class="muted">لا تنبيهات</div>'}`;
}
async function openChase(c) {
  const d = await api('followup:draft', c.id);
  const v = await ask({
    title: 'رسالة مطالبة',
    html: d.canSend ? '' : '<div class="msg warning">إرسال الإيميل غير مضبوط. انسخ النص وأرسله بنفسك، ثم اضغط «سجّل كمرسلة».</div>',
    fields: [{ name: 'to', label: 'إلى', value: d.to }, { name: 'subject', label: 'الموضوع', value: d.subject }, { name: 'body', label: 'النص (يمكنك تعديله)', type: 'textarea', value: d.body }],
    ok: d.canSend ? 'إرسال' : 'سجّل كمرسلة',
  });
  if (!v) return;
  if (d.canSend) { await api('followup:send', c.id, v); toast('أُرسلت رسالة المطالبة'); }
  else { await navigator.clipboard.writeText(v.body).catch(() => {}); await api('followup:markSent', c.id, v); toast('نُسخ النص وسُجّلت المطالبة'); }
  render();
}

// ===== الأحداث العامة =====
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-nav],[data-client],[data-tab],[data-act],[data-doc],[data-docrow],[data-acc],[data-assign],[data-open]');
  if (!t || $('#modal').contains(t)) return;
  if (t.closest('#form') && t.dataset.act) return; // أزرار المحرر لها معالجها
  e.preventDefault();
  try {
    if (t.dataset.nav) return go(t.dataset.nav);
    if (t.dataset.client) return go('client', { clientId: Number(t.dataset.client), tab: 'review', docId: null });
    if (t.dataset.tab) return go('client', { tab: t.dataset.tab });
    if (t.dataset.doc) return go('client', { docId: Number(t.dataset.doc) });
    if (t.dataset.docrow) {
      if (t.dataset.status === 'review') return go('client', { tab: 'review', docId: Number(t.dataset.docrow) });
      const d = await api('docs:get', S.clientId, Number(t.dataset.docrow));
      if (d.file_path) await api('shell:openFile', d.file_path);
      return;
    }
    if (t.dataset.acc) return editAccount(currentClient(), S.accounts[S.clientId].find((a) => a.number === t.dataset.acc));
    if (t.dataset.open) return api('shell:openFile', t.dataset.open);
    if (t.dataset.assign) {
      const row = t.closest('tr');
      const clientId = Number($('.as-client', row).value);
      await api('unassigned:assign', Number(t.dataset.assign), clientId, $('.as-role', row).value);
      toast('أُسند الملف وأصبح بانتظار المراجعة');
      await refreshSidebar(); return render();
    }
    const act = t.dataset.act;
    if (act === 'lang') return KJ_I18N.set(KJ_I18N.lang() === 'fi' ? 'ar' : 'fi');
    if (act === 'lock') { await api('auth:lock'); S.view = 'dashboard'; S.dirty = false; return boot(); }
    if (act === 'settings') return go('ai');
    if (act === 'backup') return openRestore();
    if (act === 'open-root') return api('shell:openRoot');
    if (act === 'open-inbox') return api('shell:openClientInbox', S.clientId);
    if (act === 'acc-new') return editAccount(currentClient());
    if (act === 'chase') return openChase(currentClient());
    if (act === 'bank-import') {
      const r = await api('bank:import', S.clientId);
      if (r) toast(`أُضيفت ${r.added} حركة${r.skipped ? `، وتُجوهلت ${r.skipped} مستوردة سابقاً` : ''}`);
      return render();
    }
    if (act === 'new-client' || act === 'edit-client') {
      const c = act === 'edit-client' ? currentClient() : {};
      const v = await ask({ title: c.id ? 'تعديل بيانات العميل' : 'عميل جديد', fields: clientFields(c) });
      if (!v) return;
      const id = await api('clients:save', { ...v, id: c.id });
      toast(c.id ? 'حُفظت البيانات' : 'أُضيف العميل وأُنشئ مجلده في «01_الوارد»');
      return go('client', { clientId: id, tab: c.id ? 'info' : 'review', docId: null });
    }
    if (act === 'manual') {
      const v = await ask({ title: 'مستند يدوي', fields: [{ name: 'type', label: 'النوع', type: 'select', value: 'purchase', options: Object.entries(DOC_TYPES) }, { name: 'attach', label: 'إرفاق صورة المستند (مستحسن)', type: 'checkbox', value: true }], ok: 'متابعة' });
      if (!v) return;
      const file = v.attach ? await api('dialog:pickFile') : null;
      if (v.attach && !file) return;
      const doc = await api('docs:empty', v.type);
      const id = await api('docs:manual', S.clientId, doc, file);
      return go('client', { tab: 'review', docId: id });
    }
  } catch (err) { fail(err); }
});

// تحديث عند وصول ملفات جديدة
// ===== التحديث التلقائي =====
function showUpdate(u) {
  const b = $('#updBadge'); if (!b || !u) return;
  b.classList.toggle('hidden', !(u.state === 'ready' || u.state === 'downloading'));
  if (u.state === 'downloading') { b.textContent = `يجري تنزيل التحديث ${u.percent || 0}%`; b.disabled = true; }
  if (u.state === 'ready') {
    b.disabled = false; b.textContent = `تحديث ${u.version} جاهز — أعد التشغيل`;
    b.onclick = async () => { if (!(await ask({ title: 'تثبيت التحديث الآن؟', html: '<div class="muted">سيُغلق التطبيق ويُعاد فتحه. بياناتك محفوظة ولا تتأثر.</div>', ok: 'تحديث' }))) return; api('app:installUpdate').catch(fail); };
  }
  const box = document.getElementById('updCard'); if (box) renderUpdateCard(box, u);
}
if (window.kj.onUpdate) window.kj.onUpdate(showUpdate);
function renderUpdateCard(box, u) {
  const st = { idle: '—', verifying: 'جارٍ التحقق من توقيع التحديث...', checking: 'جارٍ التحقق...', downloading: `يجري التنزيل ${u.percent || 0}%`, ready: `التحديث ${u.version} جاهز للتثبيت`, latest: 'لديك أحدث نسخة', error: 'تعذّر التحقق: ' + (u.error || '') }[u.state] || u.state;
  box.innerHTML = `<b>التحديثات</b>
    <div class="kv"><span>النسخة الحالية</span><span class="num">${esc(u.current || '')}</span></div>
    <div class="kv"><span>الحالة</span><span>${esc(u.enabled === false ? 'التحديث التلقائي يعمل في النسخة المثبّتة فقط' : st)}</span></div>
    <button class="ghost small" id="updCheck" style="margin-top:8px">التحقق من التحديثات</button>`;
  $('#updCheck').onclick = async () => { try { showUpdate(await api('app:checkUpdate')); } catch (err) { fail(err); } };
}
async function updateCard(main) {
  const box = document.createElement('div'); box.className = 'card'; box.id = 'updCard'; box.style.maxWidth = '820px'; box.style.marginTop = '16px';
  main.appendChild(box);
  const u = await api('app:updateStatus'); if (u.current) box.dataset.cur = u.current;
  renderUpdateCard(box, u); showUpdate(u);
}

window.kj.onChanged(async ({ clientId }) => {
  if ($('#app').classList.contains('hidden')) return;
  await refreshSidebar().catch(() => {});
  if (S.view === 'dashboard' || S.view === 'unassigned') return render();
  if (S.view === 'client' && (clientId === S.clientId || clientId === null) && !S.dirty && S.tab !== 'reports') render();
});

// قفل تلقائي بعد 15 دقيقة دون نشاط
let idle;
const resetIdle = () => {
  clearTimeout(idle);
  idle = setTimeout(async () => {
    if ($('#app').classList.contains('hidden')) return;
    await api('auth:lock').catch(() => {});
    S.dirty = false;
    boot();
  }, 15 * 60 * 1000);
};
['mousemove', 'keydown', 'click'].forEach((ev) => document.addEventListener(ev, resetIdle));
resetIdle();

boot().catch(fail);

// ===== المستخدمون =====
async function renderUsers(main) {
  const isAdmin = S.me && S.me.role === 'admin';
  const users = isAdmin ? await api('users:list') : [];
  const roleOpts = [['accountant', 'محاسب — كل العمل اليومي'], ['viewer', 'مشاهد — عرض فقط'], ['admin', 'مدير — كل شيء + المستخدمون']];
  main.innerHTML = `<h2>المستخدمون</h2>
    <div class="card" style="max-width:820px">
      <div class="kv"><span>المستخدم الحالي</span><span><b>${esc(S.me.display || S.me.username)}</b> (${esc(S.me.username)}) · ${esc(ROLE_LABEL[S.me.role])}</span></div>
      <button class="ghost" id="u_mypw" style="margin-top:10px">تغيير كلمة مروري</button>
    </div>
    ${isAdmin ? `<div class="toolbar"><button id="u_add">+ مستخدم جديد</button></div>
    <table><tr><th>اسم المستخدم</th><th>الاسم</th><th>الصلاحية</th><th>الحالة</th><th>أُنشئ</th><th></th></tr>
    ${users.map((u) => `<tr><td class="num notr">${esc(u.username)}</td><td class="notr">${esc(u.display)}</td><td>${esc(ROLE_LABEL[u.role])}</td>
      <td>${u.disabled ? '<span class="pill rejected">موقوف</span>' : '<span class="pill approved">نشط</span>'}</td><td class="num">${esc((u.created || '').slice(0, 10))}</td>
      <td style="white-space:nowrap"><button class="small ghost" data-uedit="${esc(u.username)}">تعديل</button> <button class="small ghost" data-upw="${esc(u.username)}">إعادة تعيين كلمة المرور</button></td></tr>`).join('')}</table>
    <div class="muted" style="margin-top:8px;font-size:12px">كل مستخدم يدخل باسمه وكلمة مروره، وكل إجراء يُسجَّل باسمه في «السجل». المشاهد يرى ويصدّر التقارير فقط. الإيقاف لا يحذف السجل.</div>` : ''}`;
  $('#u_mypw').onclick = async () => {
    const v = await ask({ title: 'تغيير كلمة مروري', fields: [{ name: 'old', label: 'كلمة المرور الحالية', type: 'password' }, { name: 'n1', label: 'كلمة المرور الجديدة (8 أحرف على الأقل)', type: 'password' }, { name: 'n2', label: 'تأكيد كلمة المرور', type: 'password' }] });
    if (!v) return;
    if (v.n1 !== v.n2) return toast('كلمتا المرور غير متطابقتين', true);
    try { await api('users:changeMyPassword', v.old, v.n1); toast('تم تغيير كلمة المرور'); } catch (err) { fail(err); }
  };
  if (!isAdmin) return;
  $('#u_add').onclick = async () => {
    const v = await ask({ title: 'مستخدم جديد', fields: [
      { name: 'username', label: 'اسم المستخدم (حروف إنجليزية)', placeholder: 'maria' }, { name: 'display', label: 'الاسم الظاهر' },
      { name: 'role', label: 'الصلاحية', type: 'select', options: roleOpts, value: 'accountant' },
      { name: 'password', label: 'كلمة المرور المؤقتة (8 أحرف على الأقل)', type: 'password' }] });
    if (!v) return;
    try { await api('users:add', v); toast('أُضيف المستخدم. أعطه كلمة المرور ليغيّرها بعد أول دخول'); render(); } catch (err) { fail(err); }
  };
  main.querySelectorAll('[data-uedit]').forEach((b) => { b.onclick = async () => {
    const u = users.find((x) => x.username === b.dataset.uedit);
    const v = await ask({ title: 'تعديل ' + u.username, fields: [{ name: 'display', label: 'الاسم الظاهر', value: u.display },
      { name: 'role', label: 'الصلاحية', type: 'select', options: roleOpts, value: u.role }, { name: 'disabled', label: 'إيقاف الحساب', type: 'checkbox', value: u.disabled }] });
    if (!v) return;
    try { await api('users:update', u.username, v); toast('حُفظت التعديلات'); render(); } catch (err) { fail(err); }
  }; });
  main.querySelectorAll('[data-upw]').forEach((b) => { b.onclick = async () => {
    const v = await ask({ title: 'كلمة مرور جديدة لـ ' + b.dataset.upw, fields: [{ name: 'p', label: 'كلمة المرور (8 أحرف على الأقل)', type: 'password' }] });
    if (!v) return;
    try { await api('users:resetPassword', b.dataset.upw, v.p); toast('تم تعيين كلمة المرور'); } catch (err) { fail(err); }
  }; });
}

// ----- الرواتب -----
async function tabPayroll(body, c) {
  const now = new Date();
  const prevMonth = new Date(now.getFullYear(), now.getMonth(), 0);
  const period = tabPayroll.period || `${prevMonth.getFullYear()}-${String(prevMonth.getMonth() + 1).padStart(2, '0')}`;
  const payDate = tabPayroll.payDate || `${period}-${String(new Date(Number(period.slice(0, 4)), Number(period.slice(5)), 0).getDate()).padStart(2, '0')}`;
  const year = payDate.slice(0, 4);
  const [emps, slips, sum, rates] = await Promise.all([api('payroll:employees', c.id), api('payroll:list', c.id, year), api('payroll:summary', c.id, payDate.slice(0, 7)), api('payroll:settings', c.id)]);
  if (!body.isConnected) return;
  const active = emps.filter((e) => e.active);
  const inputs = tabPayroll.inputs || (tabPayroll.inputs = {});
  const inp = (id, k) => esc((inputs[id] || {})[k] ?? '');
  body.innerHTML = `<div class="toolbar">
      <div><label>فترة الراتب</label><input type="month" id="prPeriod" value="${esc(period)}"></div>
      <div><label>تاريخ الدفع</label><input type="date" id="prDate" value="${esc(payDate)}"></div>
      <button class="ghost" id="prAddEmp">+ موظف جديد</button>
      <button class="ghost admin-only" id="prRates">نسب الاشتراكات</button></div>

    <h3>الموظفون</h3>
    ${emps.length ? `<table><tr><th>الاسم</th><th>النوع</th><th>الراتب / الساعة €</th><th>الضريبة</th><th>تاريخ الميلاد</th><th>الإيميل</th><th></th></tr>
    ${emps.map((e) => `<tr class="${e.active ? '' : 'muted'}"><td class="notr"><b>${esc(e.name)}</b>${e.title ? ` <span class="muted">${esc(e.title)}</span>` : ''}</td>
      <td>${e.pay_type === 'hourly' ? 'بالساعة' : 'شهري'}</td><td class="num">${fmt(e.pay_type === 'hourly' ? e.hourly_rate : e.salary)}</td>
      <td class="num">${e.tax_pct ? `${e.tax_pct}%${e.tax_limit ? ` / ${e.tax_pct_extra}% > ${fmt(e.tax_limit)}` : ''}` : '<span class="pill rejected">بلا بطاقة</span>'}</td>
      <td class="num">${esc(e.birth_date || '—')}</td><td class="num notr">${esc(e.email || '')}</td>
      <td><button class="small ghost" data-empedit="${e.id}">تعديل</button></td></tr>`).join('')}</table>` : '<div class="empty">لا يوجد موظفون بعد. أضف أول موظف من زر «موظف جديد».</div>'}

    ${active.length ? `<h3>رواتب ${esc(period)}</h3>
    <table class="pay-table"><tr><th>الموظف</th><th>الساعات</th><th>الأساسي €</th><th>إضافات €</th><th>مكافأة €</th><th>مزايا عينية €</th><th>ملاحظة</th></tr>
    ${active.map((e) => `<tr data-prrow="${e.id}"><td class="notr">${esc(e.name)}</td>
      <td><input data-k="hours" type="number" step="0.25" value="${inp(e.id, 'hours')}" ${e.pay_type === 'hourly' ? '' : 'disabled placeholder="—"'}></td>
      <td><input data-k="base" type="number" step="0.01" value="${inp(e.id, 'base')}" placeholder="${e.pay_type === 'hourly' ? 'تلقائي' : fmt(e.salary)}"></td>
      <td><input data-k="extra" type="number" step="0.01" value="${inp(e.id, 'extra')}"></td>
      <td><input data-k="bonus" type="number" step="0.01" value="${inp(e.id, 'bonus')}"></td>
      <td><input data-k="benefit" type="number" step="0.01" value="${inp(e.id, 'benefit')}"></td>
      <td><input data-k="note" style="width:150px" value="${inp(e.id, 'note')}"></td></tr>`).join('')}</table>
    <div style="display:flex;gap:8px;margin:10px 0"><button class="ghost" id="prPreview">معاينة</button><button class="good" id="prRun">ترحيل الرواتب</button></div>
    <div id="prOut"></div>` : ''}

    <h3>ما يجب تقديمه عن رواتب شهر ${esc(sum.month)}</h3>
    ${sum.count ? `<div class="grid2">
      <div class="card"><b>إقرار الضرائب الذاتية (OmaVero)</b>
        <div class="kv"><span>ضريبة مقتطعة (Ennakonpidätykset)</span><span class="num">${fmt(sum.selfAssessed.tax)} €</span></div>
        <div class="kv"><span>اشتراك صاحب العمل الصحي (Sotu)</span><span class="num">${fmt(sum.selfAssessed.sotu)} €</span></div>
        <div class="kv"><span><b>المجموع — آخر موعد</b></span><span class="num"><b>${fmt(sum.selfAssessed.total)} € — ${esc(sum.selfAssessed.due)}</b></span></div></div>
      <div class="card"><b>شركات التأمين</b>
        <div class="kv"><span>TyEL (التقاعد)</span><span class="num">${fmt(sum.tyel)} €</span></div>
        <div class="kv"><span>تأمين البطالة (Työllisyysrahasto)</span><span class="num">${fmt(sum.unemployment)} €</span></div>
        <div class="kv"><span>الحوادث والحياة الجماعي</span><span class="num">${fmt(sum.insurance)} €</span></div></div></div>
      <h4>Tulorekisteri — لكل قسيمة خلال 5 أيام من الدفع</h4>
      ${sum.tulorekisteri.map((t) => `<div class="tr-box"><b class="notr">${esc(t.name)}</b> <span class="muted num notr">${esc(t.hetu || 'henkilötunnus puuttuu')}</span>
        · الدفع ${esc(t.pay_date)} · <b>آخر موعد ${esc(t.deadline)}</b>
        <table style="margin-top:6px">${t.items.map((i) => `<tr><td class="num" style="width:60px">${i[0]}</td><td class="notr">${esc(i[1])}</td><td class="num">${fmt(i[2])} €</td></tr>`).join('')}</table></div>`).join('')}`
      : '<div class="empty">لا رواتب مدفوعة في هذا الشهر</div>'}

    <h3>القسائم ${esc(year)}</h3>
    ${slips.length ? `<table><tr><th>الفترة</th><th>الدفع</th><th>الموظف</th><th>الإجمالي €</th><th>الضريبة €</th><th>صافي الراتب €</th><th>القيد</th><th>الحالة</th><th></th></tr>
    ${slips.map((p) => `<tr class="${p.status === 'cancelled' ? 'muted' : ''}"><td class="num">${esc(p.period)}</td><td class="num">${esc(p.pay_date)}</td><td class="notr">${esc(p.name)}</td>
      <td class="num">${fmt(p.taxable)}</td><td class="num">${fmt(p.tax)}</td><td class="num"><b>${fmt(p.net)}</b></td><td class="num">${p.voucher_number || ''}</td>
      <td>${p.status === 'cancelled' ? '<span class="pill rejected">ملغاة</span>' : '<span class="pill approved">مُرحّلة</span>'}</td>
      <td style="white-space:nowrap"><button class="small ghost" data-slippdf="${p.id}">PDF</button>
        ${p.status === 'posted' ? `${p.email ? `<button class="small ghost" data-slipmail="${p.id}">إرسال للموظف</button>` : ''} <button class="small bad" data-slipcancel="${p.id}">إلغاء</button>` : ''}</td></tr>`).join('')}</table>`
      : '<div class="empty">لا قسائم لهذه السنة</div>'}
    <div class="muted" style="margin-top:8px;font-size:12px">نسب ${esc(year)}: TyEL ${rates.tyel_total}% (الموظف ${rates.tyel_employee}%)، البطالة ${rates.unemp_employer}% + ${rates.unemp_employee}%، Sotu ${rates.sotu}%، الحوادث ${rates.accident}%. القيد: الرواتب 5000، التقاعد 6100، تكاليف أخرى 6400 ← الالتزامات 2905–2926. التطبيق لا يرسل إلى Tulorekisteri مباشرة: انقل الأرقام يدوياً.</div>`;

  const keep = () => { body.querySelectorAll('[data-prrow]').forEach((tr) => { const o = {}; tr.querySelectorAll('input').forEach((i) => { if (i.value !== '') o[i.dataset.k] = i.value; }); inputs[tr.dataset.prrow] = o; }); };
  const collect = () => { keep(); return active.map((e) => ({ employeeId: e.id, ...(inputs[e.id] || {}) })); };
  $('#prPeriod', body).onchange = (ev) => { keep(); tabPayroll.period = ev.target.value; tabPayroll.payDate = null; render(); };
  $('#prDate', body).onchange = (ev) => { keep(); tabPayroll.payDate = ev.target.value; render(); };
  $('#prAddEmp', body).onclick = () => editEmployee(c, null);
  body.querySelectorAll('[data-empedit]').forEach((b) => { b.onclick = () => editEmployee(c, emps.find((e) => e.id === Number(b.dataset.empedit))); });
  $('#prRates', body).onclick = async () => {
    const L = { tyel_total: 'TyEL الإجمالي %', tyel_employee: 'TyEL حصة الموظف %', tyel_min_month: 'حد TyEL الشهري €', unemp_employer: 'البطالة — صاحب العمل %', unemp_employee: 'البطالة — الموظف %', sotu: 'Sotu صاحب العمل %', accident: 'تأمين الحوادث %', grouplife: 'التأمين الجماعي على الحياة %', no_card_pct: 'الضريبة بلا بطاقة %' };
    const v = await ask({ title: 'نسب الاشتراكات لهذا العميل', fields: Object.entries(L).map(([k, l]) => ({ name: k, label: l, type: 'number', value: rates[k] })) });
    if (!v) return;
    try { await api('payroll:saveSettings', c.id, v); toast('حُفظت النسب'); render(); } catch (err) { fail(err); }
  };
  const showPreview = (list) => {
    const t = (k) => list.reduce((s, p) => s + (Number(p[k]) || 0), 0);
    $('#prOut', body).innerHTML = `<table><tr><th>الموظف</th><th>الخاضع €</th><th>الضريبة €</th><th>TyEL €</th><th>البطالة €</th><th>صافي الراتب €</th><th>تكلفة صاحب العمل €</th><th>ملاحظات</th></tr>
      ${list.map((p) => `<tr><td class="notr">${esc(p.name)}</td><td class="num">${fmt(p.taxable)}</td><td class="num">${fmt(p.tax)} <span class="muted">(${esc(p.tax_note)})</span></td>
        <td class="num">${fmt(p.tyel_emp)}</td><td class="num">${fmt(p.unemp_emp)}</td><td class="num"><b>${fmt(p.net)}</b></td><td class="num">${fmt(p.employer_cost)}</td>
        <td style="font-size:12px">${p.notes.map((n) => `<div class="${/سالب|مرحّلة/.test(n) ? 'err' : 'muted'}">${esc(n)}</div>`).join('')}</td></tr>`).join('')}
      <tr class="tot"><td>المجموع</td><td class="num">${fmt(t('taxable'))}</td><td class="num">${fmt(t('tax'))}</td><td class="num">${fmt(t('tyel_emp'))}</td><td class="num">${fmt(t('unemp_emp'))}</td><td class="num"><b>${fmt(t('net'))}</b></td><td class="num">${fmt(t('employer_cost'))}</td><td></td></tr></table>`;
  };
  if ($('#prPreview', body)) $('#prPreview', body).onclick = async () => { try { showPreview(await api('payroll:preview', c.id, period, payDate, collect())); } catch (err) { fail(err); } };
  if ($('#prRun', body)) $('#prRun', body).onclick = async () => {
    try {
      const list = await api('payroll:preview', c.id, period, payDate, collect());
      showPreview(list);
      const n = list.filter((p) => p.taxable > 0).length;
      if (!n) return toast('لا توجد رواتب للترحيل', true);
      const ok = await ask({ title: `ترحيل ${n} قسيمة لفترة ${period}؟`, html: `<div class="muted">تاريخ الدفع ${esc(payDate)}. يُنشأ قيد لكل موظف ويمكن إلغاؤه لاحقاً بقيد عكسي.</div>`, ok: 'ترحيل' });
      if (!ok) return;
      const r = await api('payroll:run', c.id, period, payDate, collect());
      tabPayroll.inputs = {};
      toast(`رُحّلت ${r.length} قسيمة`);
      render();
    } catch (err) { fail(err); }
  };
  body.querySelectorAll('[data-slippdf]').forEach((b) => { b.onclick = async () => { try { const f = await api('payroll:pdf', c.id, Number(b.dataset.slippdf)); toast('حُفظ في ' + f); } catch (err) { fail(err); } }; });
  body.querySelectorAll('[data-slipmail]').forEach((b) => { b.onclick = async () => { try { await api('payroll:email', c.id, Number(b.dataset.slipmail)); toast('أُرسلت القسيمة للموظف'); } catch (err) { fail(err); } }; });
  body.querySelectorAll('[data-slipcancel]').forEach((b) => { b.onclick = async () => {
    const v = await ask({ title: 'إلغاء القسيمة بقيد عكسي؟', fields: [{ name: 'date', label: 'تاريخ القيد العكسي', type: 'date', value: new Date().toISOString().slice(0, 10) }], ok: 'إلغاء القسيمة', danger: true });
    if (!v) return;
    try { await api('payroll:cancel', c.id, Number(b.dataset.slipcancel), v.date); toast('أُلغيت القسيمة'); render(); } catch (err) { fail(err); }
  }; });
}

async function editEmployee(c, e) {
  e = e || { pay_type: 'monthly', active: 1 };
  const v = await ask({ title: e.id ? 'تعديل موظف' : 'موظف جديد', fields: [
    { name: 'name', label: 'الاسم الكامل', value: e.name }, { name: 'title', label: 'المسمى الوظيفي', value: e.title },
    { name: 'hetu', label: 'رقم الهوية (henkilötunnus) — يملأ تاريخ الميلاد', value: e.hetu, placeholder: '010190-123A' },
    { name: 'birth_date', label: 'تاريخ الميلاد', type: 'date', value: e.birth_date },
    { name: 'pay_type', label: 'نوع الراتب', type: 'select', options: [['monthly', 'شهري'], ['hourly', 'بالساعة']], value: e.pay_type },
    { name: 'salary', label: 'الراتب الشهري €', type: 'number', value: e.salary || '' }, { name: 'hourly_rate', label: 'أجر الساعة €', type: 'number', value: e.hourly_rate || '' },
    { name: 'tax_pct', label: 'نسبة الضريبة الأساسية % (من بطاقة الضريبة)', type: 'number', value: e.tax_pct || '' },
    { name: 'tax_pct_extra', label: 'النسبة الإضافية %', type: 'number', value: e.tax_pct_extra || '' },
    { name: 'tax_limit', label: 'حد الدخل السنوي €', type: 'number', value: e.tax_limit || '' },
    { name: 'iban', label: 'IBAN', value: e.iban }, { name: 'email', label: 'الإيميل (لإرسال القسيمة)', value: e.email },
    { name: 'address', label: 'العنوان', value: e.address }, { name: 'start_date', label: 'تاريخ بدء العمل', type: 'date', value: e.start_date },
    { name: 'active', label: 'موظف حالي', type: 'checkbox', value: !!e.active }] });
  if (!v) return;
  try { await api('payroll:saveEmployee', c.id, { ...v, id: e.id }); toast('حُفظ الموظف'); render(); } catch (err) { fail(err); }
}

// ===== إصدار التراخيص — يظهر لصاحب التطبيق فقط =====
async function refreshOwnerNav() {
  try { const o = await api('owner:state'); $('#navOwner').classList.toggle('hidden', !o.owner); } catch (_) {}
}
async function renderOwner(main) {
  const o = await api('owner:state');
  if (!o.owner) { main.innerHTML = '<div class="empty">هذه الصفحة لصاحب التطبيق فقط</div>'; return; }
  const [list, sm] = await Promise.all([api('owner:list'), api('owner:summary')]);
  const planName = { starter: 'Starter — 5 عملاء', pro: 'Pro — 25 عميلاً', office: 'Office — بلا حد' };
  const today = new Date().toISOString().slice(0, 10);
  const C = { ok: 'var(--good, #16a34a)', warn: '#d97706', bad: 'var(--bad, #dc2626)' };
  const stat = (n, l, cls = '') => `<div class="stat"><b style="color:${C[cls] || 'var(--text)'}">${n}</b><span>${l}</span></div>`;
  const expRow = (r, past) => `<tr><td class="notr"><b>${esc(r.name)}</b></td><td class="num notr">${esc(r.email || '')}</td><td>${esc(r.plan)}</td>
      <td class="num">${esc(r.expires)}</td><td class="num">${r.reminded_at ? esc(r.reminded_at.slice(0, 10)) : '—'}</td>
      <td style="white-space:nowrap">${r.email ? `<button class="small ghost" data-owremind="${esc(r.id)}">${past ? 'إرسال إشعار انتهاء' : 'إرسال تذكير'}</button>` : ''}
        <button class="small" data-owrenew="${esc(r.id)}" ${o.keyLoaded ? '' : 'disabled title="اختر ملف المفتاح الخاص أولاً"'}>تجديد</button></td></tr>`;
  main.innerHTML = `<h2>إصدار تراخيص للعملاء</h2>
    <div class="stats" style="margin-bottom:14px">
      ${stat(sm.customers, 'المشتركون')}${stat(sm.active, 'تراخيص سارية', 'ok')}${stat(sm.expiring.length, 'تنتهي خلال 30 يوماً', sm.expiring.length ? 'warn' : '')}
      ${stat(sm.expired, 'منتهية', sm.expired ? 'bad' : '')}${stat(fmt(sm.revenueYear) + ' €', 'المقبوض ' + esc(sm.year))}${stat(fmt(sm.revenue) + ' €', 'المقبوض الكلي')}
    </div>
    ${sm.expiring.length ? `<h3>تنتهي قريباً</h3><table><tr><th>العميل</th><th>الإيميل</th><th>الخطة</th><th>ينتهي</th><th>آخر تذكير</th><th></th></tr>${sm.expiring.map((r) => expRow(r, false)).join('')}</table>` : ''}
    ${sm.lapsed.length ? `<h3>منتهية ولم تُجدّد</h3><table><tr><th>العميل</th><th>الإيميل</th><th>الخطة</th><th>انتهى</th><th>آخر تذكير</th><th></th></tr>${sm.lapsed.map((r) => expRow(r, true)).join('')}</table>` : ''}
    <div class="card" style="max-width:820px">
      <div class="kv"><span>المفتاح الخاص</span><span>${o.keyLoaded ? '<span class="pill approved">محمّل لهذه الجلسة</span>' : '<span class="pill review">غير محمّل</span>'}</span></div>
      <div style="display:flex;gap:8px;margin-top:8px">
        <button class="ghost" id="ow_key">${o.keyLoaded ? 'تغيير ملف المفتاح' : 'اختيار ملف المفتاح الخاص (.pem)'}</button>
        ${o.keyLoaded ? '<button class="ghost" id="ow_forget">إزالته من الذاكرة</button>' : ''}</div>
      <div class="muted" style="font-size:12px;margin-top:8px">الملف يُقرأ من جهازك ويبقى في الذاكرة فقط حتى تقفل التطبيق. لا يُنسخ ولا يُرفع.</div>
    </div>
    <div class="card" style="max-width:820px;margin-top:14px">
      <b>ترخيص جديد</b>
      <div class="grid2" style="margin-top:8px">
        <div><label>اسم العميل / المكتب</label><input id="ow_name"></div>
        <div><label>الإيميل</label><input id="ow_email" dir="ltr"></div>
        <div><label>الخطة</label><select id="ow_plan">${Object.entries(planName).map(([k, v]) => `<option value="${k}" ${k === 'pro' ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
        <div><label>المدة</label><select id="ow_months"><option value="1">شهر</option><option value="3">3 أشهر</option><option value="6">6 أشهر</option><option value="12" selected>سنة</option><option value="24">سنتان</option><option value="0">بلا انتهاء</option></select></div>
        <div><label>المبلغ المقبوض €</label><input id="ow_price" type="number" step="0.01" min="0"></div>
        <div><label>ملاحظة (مثلاً: تحويل بنكي بتاريخ ...)</label><input id="ow_note"></div>
      </div>
      <button id="ow_issue" style="margin-top:10px" ${o.keyLoaded ? '' : 'disabled'}>إصدار المفتاح</button>
      <div id="ow_out"></div>
    </div>
    <h3>التراخيص المُصدرة (${list.length})</h3>
    ${list.length ? `<table><tr><th>العميل</th><th>الإيميل</th><th>الخطة</th><th>ينتهي</th><th>الحالة</th><th>أُرسل</th><th></th></tr>
    ${list.map((r) => `<tr class="${r.renewed_by ? 'muted' : ''}"><td class="notr"><b>${esc(r.name)}</b>${r.price ? ` <span class="muted">${fmt(r.price)} €</span>` : ''}${r.note ? `<div class="muted" style="font-size:12px">${esc(r.note)}</div>` : ''}</td><td class="num notr">${esc(r.email || '')}</td>
      <td>${esc(r.plan)}</td><td class="num">${esc(r.expires || 'بلا انتهاء')}</td>
      <td>${r.renewed_by ? '<span class="pill">جُدّد</span>' : !r.expires || r.expires >= today ? '<span class="pill approved">ساري</span>' : '<span class="pill rejected">منتهٍ</span>'}</td>
      <td class="num">${esc((r.sent_at || '').slice(0, 10))}</td>
      <td style="white-space:nowrap"><button class="small ghost" data-owcopy="${esc(r.id)}">نسخ المفتاح</button> ${r.email ? `<button class="small ghost" data-owsend="${esc(r.id)}">إرسال بالإيميل</button>` : ''}</td></tr>`).join('')}</table>`
      : '<div class="empty">لم تُصدر تراخيص بعد</div>'}
    <div class="muted" style="font-size:12px;margin-top:8px">للتجديد: أصدر مفتاحاً جديداً لنفس العميل بمدة جديدة، ويفعّله فوق القديم. هذه الصفحة لا تظهر للعملاء أبداً.</div>`;
  $('#ow_key').onclick = async () => { try { if (await api('owner:loadKey')) { toast('حُمّل المفتاح الخاص'); render(); } } catch (err) { fail(err); } };
  if ($('#ow_forget')) $('#ow_forget').onclick = async () => { await api('owner:forgetKey'); render(); };
  $('#ow_issue').onclick = async () => {
    try {
      const r = await api('owner:issue', { name: $('#ow_name').value, email: $('#ow_email').value, plan: $('#ow_plan').value, months: $('#ow_months').value, note: $('#ow_note').value, price: $('#ow_price').value });
      try { await navigator.clipboard.writeText(r.key); } catch (_) {}
      toast('صدر المفتاح ونُسخ');
      await renderOwner(main);
      $('#ow_out').innerHTML = `<div class="msg info" style="margin-top:10px">مفتاح <b class="notr">${esc(r.name)}</b> (نُسخ تلقائياً):<textarea readonly dir="ltr" style="width:100%;height:80px;margin-top:6px;font-size:11px">${esc(r.key)}</textarea></div>`;
    } catch (err) { fail(err); }
  };
  main.querySelectorAll('[data-owcopy]').forEach((b) => { b.onclick = async () => { const r = list.find((x) => x.id === b.dataset.owcopy); try { await navigator.clipboard.writeText(r.license_key); toast('نُسخ المفتاح'); } catch (err) { fail(err); } }; });
  main.querySelectorAll('[data-owremind]').forEach((b) => { b.onclick = async () => { try { await api('owner:remind', b.dataset.owremind); toast('أُرسل التذكير'); render(); } catch (err) { fail(err); } }; });
  main.querySelectorAll('[data-owrenew]').forEach((b) => { b.onclick = async () => {
    const r = list.find((x) => x.id === b.dataset.owrenew);
    const v = await ask({ title: 'تجديد ترخيص ' + r.name, html: `<div class="muted">إن لم يكن الترخيص قد انتهى، تبدأ المدة الجديدة من ${esc(r.expires || '')}، فلا يخسر العميل أيامه.</div>`, fields: [
      { name: 'plan', label: 'الخطة', type: 'select', options: Object.entries(planName), value: r.plan },
      { name: 'months', label: 'المدة', type: 'select', options: [['1', 'شهر'], ['3', '3 أشهر'], ['6', '6 أشهر'], ['12', 'سنة'], ['24', 'سنتان']], value: '12' },
      { name: 'price', label: 'المبلغ المقبوض €', type: 'number' }, { name: 'note', label: 'ملاحظة' }], ok: 'تجديد' });
    if (!v) return;
    try {
      const n = await api('owner:renew', r.id, { ...v, months: Number(v.months) });
      try { await navigator.clipboard.writeText(n.key); } catch (_) {}
      toast(`جُدّد حتى ${n.expires} ونُسخ المفتاح الجديد`);
      await renderOwner(main);
      if (r.email && await ask({ title: 'إرسال المفتاح الجديد للعميل بالإيميل؟', ok: 'إرسال' })) { await api('owner:send', n.id); toast('أُرسل المفتاح للعميل'); render(); }
    } catch (err) { fail(err); }
  }; });
  main.querySelectorAll('[data-owsend]').forEach((b) => { b.onclick = async () => { try { await api('owner:send', b.dataset.owsend); toast('أُرسل المفتاح للعميل'); render(); } catch (err) { fail(err); } }; });
}
