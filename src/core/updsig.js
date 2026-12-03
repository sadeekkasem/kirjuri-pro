// التحقق من توقيع التحديثات: كل ملف تثبيت يُنشر معه توقيع Ed25519 بمفتاح لا يملكه إلا صاحب التطبيق.
// لو سُرق «مفتاح النشر» من GitHub فلن يستطيع أحد نشر تحديث يقبله التطبيق.
const fs = require('fs');
const crypto = require('crypto');

const UPDATE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAU38hylkt2C4+KCIyg3lYklKN3ndAXuhPFAlR/a7JTdM=
-----END PUBLIC KEY-----`;

const message = (version, sha512) => Buffer.from(`kirjuri-update\n${version}\n${sha512}`);

function sha512File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha512');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('base64')));
  });
}

function signUpdate(version, sha512, privatePem) {
  return crypto.sign(null, message(version, sha512), crypto.createPrivateKey(privatePem)).toString('base64');
}

// sigDoc: { version, sha512, sig }
async function verifyUpdate(file, version, sigDoc, publicPem = UPDATE_PUBLIC_KEY) {
  if (!sigDoc || sigDoc.version !== version || !sigDoc.sha512 || !sigDoc.sig) throw new Error('التحديث بلا توقيع صالح');
  const ok = crypto.verify(null, message(version, sigDoc.sha512), crypto.createPublicKey(publicPem), Buffer.from(sigDoc.sig, 'base64'));
  if (!ok) throw new Error('توقيع التحديث غير صحيح');
  const actual = await sha512File(file);
  if (actual !== sigDoc.sha512) throw new Error('ملف التحديث لا يطابق التوقيع');
  return true;
}

module.exports = { UPDATE_PUBLIC_KEY, sha512File, signUpdate, verifyUpdate, message };
