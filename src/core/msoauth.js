// تسجيل دخول Microsoft 365 / Outlook بطريقة «رمز الجهاز» (OAuth2 Device Code)
// لا تُحفظ كلمة مرور: يُحفظ refresh token مشفّراً فقط، ويُجدَّد access token تلقائياً.
const SCOPES = 'openid profile email offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send';
const MS_HOSTS = { imap_host: 'outlook.office365.com', imap_port: 993, smtp_host: 'smtp.office365.com', smtp_port: 587 };
const base = (tenant) => `https://login.microsoftonline.com/${encodeURIComponent(tenant || 'common')}/oauth2/v2.0`;

async function post(fetchFn, url, form) {
  const r = await fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() });
  let j = {}; try { j = await r.json(); } catch (_) {}
  return { ok: r.ok, status: r.status, body: j };
}

function msError(b) {
  const code = (b && b.error) || '';
  const map = {
    invalid_client: 'معرّف التطبيق (Client ID) غير صحيح أو لم يُفعَّل خيار «Allow public client flows»',
    unauthorized_client: 'تطبيق Azure لا يسمح بهذا النوع من الدخول — فعّل «Allow public client flows»',
    invalid_grant: 'انتهت صلاحية الدخول — سجّل الدخول بحساب Microsoft من جديد',
    expired_token: 'انتهت مهلة إدخال الرمز — ابدأ من جديد',
    authorization_declined: 'رُفض الإذن من حساب Microsoft',
    invalid_scope: 'الصلاحيات غير مضافة في تطبيق Azure (IMAP.AccessAsUser.All و SMTP.Send)',
  };
  return new Error(map[code] || ('Microsoft: ' + (b.error_description || code || 'خطأ غير معروف')).split('\r\n')[0]);
}

async function startDeviceCode({ clientId, tenant, fetchFn = fetch }) {
  if (!/^[0-9a-f-]{36}$/i.test(String(clientId || '').trim())) throw new Error('معرّف التطبيق (Client ID) يجب أن يكون بصيغة GUID مثل 1234abcd-…');
  const r = await post(fetchFn, base(tenant) + '/devicecode', { client_id: clientId.trim(), scope: SCOPES });
  if (!r.ok) throw msError(r.body);
  return r.body; // user_code, device_code, verification_uri, expires_in, interval
}

async function pollDeviceToken({ clientId, tenant, deviceCode, interval = 5, expiresIn = 900, fetchFn = fetch, sleep = (ms) => new Promise((s) => setTimeout(s, ms)), isCancelled = () => false }) {
  const until = Date.now() + expiresIn * 1000;
  let wait = Math.max(1, interval);
  while (Date.now() < until) {
    await sleep(wait * 1000);
    if (isCancelled()) throw new Error('أُلغي تسجيل الدخول');
    const r = await post(fetchFn, base(tenant) + '/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: clientId.trim(), device_code: deviceCode });
    if (r.ok) return r.body;
    const e = r.body.error;
    if (e === 'authorization_pending') continue;
    if (e === 'slow_down') { wait += 5; continue; }
    throw msError(r.body);
  }
  throw msError({ error: 'expired_token' });
}

function userFromIdToken(tok) {
  try {
    const p = JSON.parse(Buffer.from(String(tok.id_token || '').split('.')[1], 'base64url').toString('utf8'));
    return String(p.preferred_username || p.email || p.upn || '').toLowerCase();
  } catch (_) { return ''; }
}

class MsAuth {
  constructor({ getSecret, setSecret, getConfig, fetchFn = fetch, now = () => Date.now() }) {
    Object.assign(this, { getSecret, setSecret, getConfig, fetchFn, now });
    this.cache = null; // { token, exp }
  }
  connected() { return !!this.getSecret('ms_refresh'); }
  accessToken() { return this.cache && this.cache.exp > this.now() + 60000 ? this.cache.token : null; }
  saveTokens(tok) {
    if (tok.refresh_token) this.setSecret('ms_refresh', tok.refresh_token);
    this.cache = { token: tok.access_token, exp: this.now() + (Number(tok.expires_in) || 3600) * 1000 };
  }
  async ensure() {
    if (this.accessToken()) return this.cache.token;
    const rt = this.getSecret('ms_refresh');
    const cfg = this.getConfig() || {};
    if (!rt || !cfg.ms_client_id) throw new Error('حساب Microsoft غير مربوط — اضغط «تسجيل الدخول بحساب Microsoft»');
    const r = await post(this.fetchFn, base(cfg.ms_tenant) + '/token', { grant_type: 'refresh_token', client_id: cfg.ms_client_id, refresh_token: rt, scope: SCOPES });
    if (!r.ok) { if (r.body.error === 'invalid_grant') this.setSecret('ms_refresh', ''); throw msError(r.body); }
    this.saveTokens(r.body);
    return this.cache.token;
  }
  clear() { this.cache = null; this.setSecret('ms_refresh', ''); }
}

module.exports = { SCOPES, MS_HOSTS, startDeviceCode, pollDeviceToken, userFromIdToken, MsAuth, msError };
