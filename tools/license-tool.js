#!/usr/bin/env node
// أداة إصدار مفاتيح الترخيص — لصاحب التطبيق فقط. لا تُوزَّع مع التطبيق.
// الاستخدام:
//   node tools/license-tool.js issue --key kirjuri-private-key.pem --name "Tilitoimisto X" --email x@y.fi --plan pro --months 12
//   node tools/license-tool.js check KJR1-....
// الخطط: starter (5 عملاء) | pro (25) | office (بلا حد). --months 0 = بلا انتهاء.
const fs = require('fs');
const crypto = require('crypto');
const { signLicense, parseLicense, PLANS } = require('../src/core/license');

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };

if (cmd === 'issue') {
  const keyFile = opt('key', 'kirjuri-private-key.pem');
  if (!fs.existsSync(keyFile)) { console.error('لم أجد ملف المفتاح الخاص: ' + keyFile); process.exit(1); }
  const plan = opt('plan', 'pro');
  if (!PLANS[plan]) { console.error('الخطة: starter | pro | office'); process.exit(1); }
  const months = Number(opt('months', '12'));
  const expires = months > 0 ? new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + months, new Date().getUTCDate())).toISOString().slice(0, 10) : null;
  const payload = { id: crypto.randomBytes(6).toString('hex'), name: opt('name', ''), email: opt('email', ''), plan, expires, issued: new Date().toISOString().slice(0, 10) };
  const key = signLicense(payload, fs.readFileSync(keyFile, 'utf8'));
  console.log('\nمفتاح الترخيص:\n\n' + key + '\n');
  console.log(JSON.stringify(payload, null, 2));
  fs.appendFileSync('licenses-issued.csv', [payload.issued, payload.id, payload.name, payload.email, plan, expires || 'never', key].join(';') + '\n');
  console.log('\nسُجّل في licenses-issued.csv');
} else if (cmd === 'check') {
  try { console.log(parseLicense(args[1])); } catch (e) { console.error(e.message); process.exit(1); }
} else {
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 7).join('\n'));
}
