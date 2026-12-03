// اختبار مرئي: يشغّل الواجهة فعلياً ويلتقط صوراً (يُستدعى فقط مع KJ_SMOKE)
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

module.exports = async function smoke(win, folders) {
  const out = process.env.KJ_SMOKE;
  fs.mkdirSync(out, { recursive: true });
  const wc = win.webContents;
  const errors = [];
  wc.on('console-message', (_e, level, msg) => { if (level >= 2) errors.push(msg); });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const js = (code) => wc.executeJavaScript(`(async()=>{${code}})()`);
  const shot = async (name) => { await wait(700); fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage()).toPNG()); };
  const click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click()`);
  let step='';
  const setv = (sel, v) => { step = sel; return js(`const el=document.querySelector(${JSON.stringify(sel)}); el.value=${JSON.stringify(v)}; el.dispatchEvent(new Event('input',{bubbles:true}));`); };
  try {
    await wait(800);
    if (process.env.KJ_LANG === 'fi') { await js(`localStorage.setItem('kj_ui_lang','fi'); location.reload();`).catch(() => {}); await wait(1500); }
    await shot('01_setup');
    await setv('#pw', 'salasana123'); await setv('#pw2', 'salasana123'); await click('#authBtn');
    await wait(1200);
    await shot('02_dashboard_empty');
    // عميلان
    for (const [n, y] of [['Ravintola Alsham Oy', '3123456-7'], ['Kauppa Alnoor Tmi', '3234567-8']]) {
      await click('[data-act="new-client"]'); await wait(300);
      await setv('#f_name', n); await setv('#f_y_tunnus', y); await click('#m_ok'); await wait(900);
    }
    // ملف يصل إلى مجلد العميل الأول (بدون مفتاح API ← إدخال يدوي في المراجعة)
    fs.copyFileSync(path.join(__dirname, 'sample-invoice.pdf'), path.join(folders.inbox, 'Ravintola_Alsham_Oy', 'lasku-1001.pdf'));
    await wait(4500);
    await js(`[...document.querySelectorAll('.client-item')].find(e=>e.textContent.includes('Alsham')).click()`); await wait(1500);
    await shot('02b_review_new');
    // تعبئة النموذج
    await setv('[data-k="party.name"]', 'Kesko Oyj'); await setv('[data-k="party.y_tunnus"]', '0109862-8');
    await setv('[data-k="invoice_number"]', 'K-1001'); await setv('[data-k="invoice_date"]', '2026-11-14');
    await setv('[data-l="0"][data-f="description"]', 'Elintarvikkeet');
    await js(`const s=document.querySelector('[data-l="0"][data-f="vat_rate"]'); s.value='13.5'; s.dispatchEvent(new Event('input',{bubbles:true}));`);
    await setv('[data-l="0"][data-f="net"]', '100');
    await click('[data-act="sync-totals"]'); await wait(800);
    await shot('03_review_filled');
    await click('[data-act="approve"]'); await wait(1500);
    await shot('04_after_approve');
    // المرحلة 2: استيراد كشف بنك (نستبدل نافذة اختيار الملف)
    const { dialog } = require('electron');
    const csvPath = path.join(out, 'op.csv');
    fs.writeFileSync(csvPath, 'Kirjauspäivä;Määrä EUROA;Saaja/Maksaja;Viite;Viesti;Arkistointitunnus\n20.11.2026;-113,50;KESKO OYJ;;Lasku K-1001;X1\n21.11.2026;-12,50;OP;;Palvelumaksu;X2\n');
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [csvPath] });
    await click('[data-tab="bank"]'); await wait(1000);
    await click('[data-act="bank-import"]'); await wait(1500);
    await shot('04b_bank');
    await js(`document.querySelector('#acceptSure')?.click()`); await wait(1500);
    await click('[data-tab="followup"]'); await wait(1200);
    await shot('04c_followup');
    await js(`document.querySelector('[data-act="chase"]')?.click()`); await wait(1200);
    await shot('04d_chase');
    await js(`document.querySelector('#m_cancel')?.click()`); await wait(300);
    await click('[data-tab="journal"]'); await wait(1200);
    await js(`document.querySelector('details.voucher')?.setAttribute('open','')`);
    await shot('05_journal');
    await click('[data-tab="reports"]'); await wait(1200);
    await js(`const s=document.querySelector('#rf'); s.value='2026-11-01'; document.querySelector('#rt').value='2026-11-30'; document.querySelector('#rGo').click();`); await wait(1200);
    await shot('06_vat_report');
    // 0.4: فاتورة مبيعات، أصول، قوائم سنوية
    await js(`window.confirm = () => true;`);
    await js(`const c=(await window.kj.call('clients:list')).data.find(x=>x.name.includes('Alsham')); await window.kj.call('clients:save', {...c, iban:'FI21 1234 5600 0007 85', address:'Torikatu 1\\n05800 Hyvinkää'})`);
    await js(`[...document.querySelectorAll('.client-item')].find(e=>e.textContent.includes('Alsham')).click()`); await wait(1200);
    await click('[data-tab="invoices"]'); await wait(1000);
    await click('#newInv'); await wait(1000);
    await setv('[data-c="name"]', 'Ravintola Asiakas Oy'); await setv('[data-c="email"]', 'asiakas@example.fi'); await setv('[data-c="address"]', 'Katu 2, 00100 Helsinki');
    await setv('[data-i="0"][data-k="description"]', 'Pizza catering'); await setv('[data-i="0"][data-k="qty"]', '3'); await setv('[data-i="0"][data-k="price"]', '100');
    await js(`const s=document.querySelector('[data-i="0"][data-k="vat_rate"]'); s.value='13.5'; s.dispatchEvent(new Event('input',{bubbles:true}));`);
    await wait(500);
    await shot('08_invoice_form');
    await click('#issueInv'); await wait(4000);
    await shot('09_invoice_list');
    const invList = await js(`return (await window.kj.call('inv:list', 1)).data`);
    global.__inv = { count: invList.length, file: invList[0] && invList[0].file, pdfOk: invList[0] && fs.existsSync(invList[0].file) && fs.readFileSync(invList[0].file).slice(0, 4).toString() === '%PDF' };
    // أصل وإهلاك
    await js(`await window.kj.call('assets:add', 1, {name:'Pizzauuni', category:'machinery', acquired:'2026-03-01', cost: 8000})`);
    await click('[data-tab="assets"]'); await wait(300);
    await js(`const y=document.querySelector('#depYear'); if (y) { y.value='2026'; y.dispatchEvent(new Event('change',{bubbles:true})); }`); await wait(1500);
    await shot('10_assets');
    await js(`document.querySelector('#runDep')?.click()`); await wait(1500);
    // القوائم السنوية
    await click('[data-tab="annual"]'); await wait(300);
    await js(`const y=document.querySelector('#anYear'); y.value='2026'; y.dispatchEvent(new Event('change',{bubbles:true}));`); await wait(1500);
    await shot('11_annual');
    const pdf = await js(`return await window.kj.call('annual:pdf', 1, '2026', {staff: 2, place: 'Hyvinkää'})`);
    global.__annual = { ok: pdf.ok, error: pdf.error, pdfOk: pdf.ok && fs.readFileSync(pdf.data).slice(0, 4).toString() === '%PDF', size: pdf.ok && fs.statSync(pdf.data).size };
    if (pdf.ok) fs.copyFileSync(pdf.data, path.join(out, 'Tilinpaatos_2026.pdf'));
    if (global.__inv.pdfOk) fs.copyFileSync(global.__inv.file, path.join(out, 'Lasku.pdf'));
    // 0.5: إشعار دائن، بطاقة QR، الترخيص، المساعد
    const inv1 = (await js(`return (await window.kj.call('inv:list', 1)).data`))[0];
    const cr = await js(`return await window.kj.call('inv:credit', 1, ${inv1 ? inv1.id : 0}, 'Peruttu', false)`);
    await click('[data-tab="invoices"]'); await wait(1200);
    await shot('12_credit_note');
    fs.writeFileSync(path.join(out, 'progress.txt'), 'setConfig');
    const sc = await js(`return await window.kj.call('email:setConfig', {user:'laskut@example.fi', imap_host:'imap.gmail.com', smtp_host:'smtp.gmail.com'}, '')`);
    fs.writeFileSync(path.join(out, 'progress.txt'), 'card ' + JSON.stringify(sc));
    const card = await Promise.race([js(`return await window.kj.call('client:card', 1)`), wait(30000).then(() => ({ ok: false, error: 'timeout' }))]);
    fs.writeFileSync(path.join(out, 'progress.txt'), 'after card ' + JSON.stringify(card));
    global.__v05 = { credit: cr.ok ? cr.data.number : cr.error, creditPdf: cr.ok && fs.readFileSync(cr.data.file).slice(0, 4).toString() === '%PDF', card: card.ok && fs.existsSync(card.data) };
    if (card.ok) fs.copyFileSync(card.data, path.join(out, 'Kortti.pdf'));
    if (cr.ok) fs.copyFileSync(cr.data.file, path.join(out, 'Hyvityslasku.pdf'));
    await click('[data-tab="assistant"]'); await wait(1000);
    await shot('13_assistant');
    await click('[data-nav="license"]'); await wait(1000);
    await shot('14_license');
    // 0.7: الرواتب
    await js(`[...document.querySelectorAll('.client-item')].find(e=>e.textContent.includes('Alsham')).click()`); await wait(1200);
    await click('[data-tab="payroll"]'); await wait(1200);
    await setv('#prPeriod', '2026-11'); await js(`document.querySelector('#prPeriod').dispatchEvent(new Event('change',{bubbles:true}))`); await wait(1000);
    await click('#prAddEmp'); await wait(400);
    await setv('#f_name', 'Aino Virtanen'); await setv('#f_hetu', '131052-308T'); await setv('#f_salary', '2800'); await setv('#f_tax_pct', '18.5');
    await setv('#f_iban', 'FI2112345600000785'); await setv('#f_email', 'aino@example.fi');
    await click('#m_ok'); await wait(1200);
    await click('#prAddEmp'); await wait(400);
    await setv('#f_name', 'Omar Haddad'); await setv('#f_birth_date', '1995-04-02');
    await js(`const s=document.querySelector('#f_pay_type'); s.value='hourly';`);
    await setv('#f_hourly_rate', '14.5'); await setv('#f_tax_pct', '12');
    await click('#m_ok'); await wait(1200);
    await js(`const r=[...document.querySelectorAll('[data-prrow]')].find(x=>x.textContent.includes('Omar')); const i=r.querySelector('[data-k="hours"]'); i.value='120';`);
    await js(`const r=[...document.querySelectorAll('[data-prrow]')].find(x=>x.textContent.includes('Aino')); r.querySelector('[data-k="benefit"]').value='150';`);
    await click('#prPreview'); await wait(1200);
    await shot('15_payroll_preview');
    await click('#prRun'); await wait(1200); await click('#m_ok'); await wait(2000);
    await shot('16_payroll_posted');
    const slipPdf = await js(`const l=(await window.kj.call('payroll:list', 1, 2026)).data; return await window.kj.call('payroll:pdf', 1, l[0].id)`);
    if (slipPdf.ok) fs.copyFileSync(slipPdf.data, path.join(out, 'Palkkalaskelma.pdf'));
    global.__payroll = { slips: (await js(`return (await window.kj.call('payroll:list', 1, 2026)).data.length`)), pdf: slipPdf.ok || slipPdf.error };
    // 0.7: المستخدمون
    await click('[data-nav="users"]'); await wait(1000);
    await click('#u_add'); await wait(300);
    await setv('#f_username', 'maria'); await setv('#f_display', 'Maria Korhonen');
    await setv('#f_password', 'maria-salasana'); await click('#m_ok'); await wait(1200);
    await shot('17_users');
    // 0.8: صفحة إصدار التراخيص للمالك
    await js(`return (await window.kj.call('license:activate', 'KJR1-eyJpZCI6IjJmOGUxZjU1N2RlNCIsIm5hbWUiOiJTYWRlZWsgVHJhYmxzaWEiLCJlbWFpbCI6InNhZGVlay5sYXNrdUBnbWFpbC5jb20iLCJwbGFuIjoib2ZmaWNlIiwiZXhwaXJlcyI6bnVsbCwiaXNzdWVkIjoiMjAyNi0xMi0wMiJ9.-wBk1ClYwTXxGD_kQST8RPRC31sklzUN6n-5V-kUvyQA9tNWcPfKWI_AUHsx8pr3qPfOTKd-BPbMaZIkkyd1AA')).ok`);
    await click('[data-nav="license"]'); await wait(800);
    await click('[data-nav="owner"]'); await wait(800);
    await js(`await window.kj.call('owner:list')`);
    global.__seedOwner && global.__seedOwner();
    await click('[data-nav="users"]'); await wait(300); await click('[data-nav="owner"]'); await wait(1000);
    await shot('18_owner');
    await click('[data-nav="email"]'); await wait(1200);
    await js(`document.querySelector('input[name="e_auth"][value="ms"]').click()`); await wait(300); await shot('06b2_email_ms'); await js(`document.querySelector('input[name="e_auth"][value="password"]').click()`);
    await shot('06b_email');
    // 0.3: صفحة الذكاء الاصطناعي — مفتاح Gemini وميزانية
    await js(`await window.kj.call('ai:set', {provider:'gemini', keys:{gemini:'AIzaFAKEKEY123'}, budget: 10, stopOnBudget: true})`);
    await click('[data-nav="ai"]'); await wait(1200);
    await js(`document.querySelector('[data-test="gemini"]').click()`); await wait(2500);
    await shot('06c_ai');
    const wrongKey = await js(`return await window.kj.call('ai:set', {keys:{claude:'AIzaNotClaude'}})`);
    await click('[data-nav="dashboard"]'); await wait(1500);
    await shot('07_dashboard');
    global.__wrongKey = wrongKey;
    const done = fs.existsSync(path.join(folders.root, '03_تمت_المراجعة', 'Ravintola_Alsham_Oy', '2026', '11', 'المشتريات'));
    const matched = await js(`return (await window.kj.call('bank:list', 1, 'matched')).data.length`).catch((e) => 'err ' + e.message);
    // صفحة الإيميل: حروف عربية في كلمة المرور تُرفض برسالة واضحة
    await click('[data-nav="email"]'); await wait(1000);
    const arPass = await js(`return await window.kj.call('email:setConfig', {user:'a@gmail.com', imap_host:'imap.gmail.com', smtp_host:'smtp.gmail.com'}, 'شيسب')`);
    // الاسترجاع من نسخة اليوم (أُخذت عند الإنشاء قبل إضافة العملاء)
    const list = await js(`return (await window.kj.call('backup:list')).data`);
    const rest = await js(`return await window.kj.call('backup:restore', ${JSON.stringify((list[0] || {}).date)})`);
    const unlock = await js(`return (await window.kj.call('auth:unlock','salasana123')).data`);
    // بعد الاسترجاع: يعود المستخدم الوحيد admin؛ نجرّب الدخول بدور المشاهد على نسخة جديدة لاحقاً
    const clientsAfter = await js(`return (await window.kj.call('clients:list')).data.length`);
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ errors, movedToDone: done, bankMatched: matched, v05: global.__v05, invoice: global.__inv, annual: global.__annual, wrongKeyRejected: global.__wrongKey && !global.__wrongKey.ok && global.__wrongKey.error, arPassRejected: !arPass.ok && arPass.error, backups: list.length, restoreOk: rest.ok, payroll: global.__payroll, kept: rest.data && fs.existsSync(rest.data.kept), unlock, clientsAfter }, null, 2));
  } catch (e) {
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ fatal: e.stack, step, errors }, null, 2));
  }
  app.quit();
};
