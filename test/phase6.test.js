// اختبارات 0.6: القاموس الفنلندي + دخول Microsoft بالرمز
const assert = require('assert');
const MS = require('../src/core/msoauth');
const { Mailer } = require('../src/core/email');
const T = []; const t = (n, f) => T.push([n, f]);

t('القاموس: كل النصوص العربية في الواجهة مترجمة تقريباً', () => {
  global.window = {};
  for (const n of [1, 2, 3, 4]) require(`../src/renderer/i18n-fi-${n}.js`);
  const d = window.KJ_FI; const keys = Object.keys(d);
  assert.ok(keys.length > 800);
  for (const k of keys) assert.ok(!/[؀-ۿ]/.test(d[k]), 'ترجمة فيها عربي: ' + k);
  const fs = require('fs'); const html = fs.readFileSync(__dirname + '/../src/renderer/index.html', 'utf8');
  for (const n of ['i18n-fi-1.js', 'i18n-fi-2.js', 'i18n-fi-3.js', 'i18n-fi-4.js', 'i18n.js']) assert.ok(html.indexOf(n) < html.indexOf('app.js'));
});

t('Microsoft: رمز الجهاز ثم توكن ثم تجديد', async () => {
  const calls = []; let polls = 0;
  const idt = 'x.' + Buffer.from(JSON.stringify({ preferred_username: 'Laskut@Toimisto.fi' })).toString('base64url') + '.y';
  const fetchFn = async (url, o) => {
    const b = Object.fromEntries(new URLSearchParams(o.body)); calls.push([url, b]);
    const res = (ok, body) => ({ ok, status: ok ? 200 : 400, json: async () => body });
    if (url.endsWith('/devicecode')) return res(true, { user_code: 'ABC123', device_code: 'dc', verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900, interval: 1 });
    if (b.grant_type.includes('device_code')) return ++polls < 3 ? res(false, { error: 'authorization_pending' }) : res(true, { access_token: 'AT1', refresh_token: 'RT1', expires_in: 3600, id_token: idt });
    if (b.grant_type === 'refresh_token') return b.refresh_token === 'RT1' ? res(true, { access_token: 'AT2', refresh_token: 'RT2', expires_in: 3600 }) : res(false, { error: 'invalid_grant' });
  };
  await assert.rejects(MS.startDeviceCode({ clientId: 'nope', fetchFn }), /GUID/);
  const id = '11111111-2222-3333-4444-555555555555';
  const info = await MS.startDeviceCode({ clientId: id, fetchFn });
  assert.equal(info.user_code, 'ABC123');
  assert.ok(calls[0][1].scope.includes('IMAP.AccessAsUser.All'));
  const tok = await MS.pollDeviceToken({ clientId: id, deviceCode: 'dc', interval: 1, fetchFn, sleep: async () => {} });
  assert.equal(polls, 3);
  assert.equal(MS.userFromIdToken(tok), 'laskut@toimisto.fi');
  const sec = {}; let now = 0;
  const a = new MS.MsAuth({ getSecret: (k) => sec[k], setSecret: (k, v) => { sec[k] = v; }, getConfig: () => ({ ms_client_id: id }), fetchFn, now: () => now });
  a.saveTokens(tok);
  assert.equal(await a.ensure(), 'AT1');
  now += 3600 * 1000; // انتهت صلاحية التوكن
  assert.equal(await a.ensure(), 'AT2');
  assert.equal(sec.ms_refresh, 'RT2');
  sec.ms_refresh = 'bad'; now += 3600 * 1000;
  await assert.rejects(a.ensure(), /انتهت صلاحية الدخول/);
  assert.equal(sec.ms_refresh, '');
});

t('Microsoft: رفض الإذن ورسالة الخطأ', async () => {
  const fetchFn = async () => ({ ok: false, json: async () => ({ error: 'authorization_declined' }) });
  await assert.rejects(MS.pollDeviceToken({ clientId: '11111111-2222-3333-4444-555555555555', deviceCode: 'x', fetchFn, sleep: async () => {} }), /رُفض الإذن/);
});

t('Mailer يرسل بـ OAuth2 عند وجود توكن', async () => {
  let seen = null, prepared = 0;
  const m = new Mailer({
    getConfig: () => ({ smtp_host: 'smtp.office365.com', smtp_port: 587, user: 'a@b.fi' }),
    getPassword: () => ({ accessToken: 'AT' }), prepare: async () => { prepared++; },
    transportFactory: (cfg, cred) => ({ sendMail: async (o) => { seen = { cred, o }; return {}; } }),
  });
  await m.send({ to: 'x@y.fi', subject: 's', text: 't' });
  assert.equal(prepared, 1); assert.equal(seen.cred.accessToken, 'AT');
  // المصنع الافتراضي يبني auth من نوع OAuth2
  const nm = require('nodemailer'); const orig = nm.createTransport; let opts;
  nm.createTransport = (o) => { opts = o; return { sendMail: async () => ({}) }; };
  const m2 = new Mailer({ getConfig: () => ({ smtp_host: 'smtp.office365.com', smtp_port: 587, user: 'a@b.fi' }), getPassword: () => ({ accessToken: 'AT' }) });
  await m2.send({ to: 'x@y.fi', subject: 's', text: 't' });
  nm.createTransport = orig;
  assert.deepEqual(opts.auth, { type: 'OAuth2', user: 'a@b.fi', accessToken: 'AT' });
  assert.equal(opts.secure, false);
});

(async () => {
  for (const [n, f] of T) { try { await f(); console.log('✓', n); } catch (e) { console.error('✗', n, '\n', e); process.exit(1); } }
  console.log('\nكل اختبارات 0.6 نجحت');
})();
