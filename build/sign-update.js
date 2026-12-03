// يُستدعى من electron-builder بعد البناء: يوقّع ملف التثبيت ويضيف ملف التوقيع إلى ما يُنشر.
// المفتاح الخاص يأتي من سر GitHub باسم UPDATE_SIGNING_KEY ولا يوجد في الكود.
const fs = require('fs');
const path = require('path');
const { sha512File, signUpdate, checkSigningKey } = require('../src/core/updsig');

exports.default = async function (result) {
  const exe = result.artifactPaths.find((p) => /Setup-.*\.exe$/.test(p));
  if (!exe) return [];
  const pem = process.env.UPDATE_SIGNING_KEY;
  if (!pem) {
    if (process.env.KJ_PUBLISH === '1') throw new Error('UPDATE_SIGNING_KEY مفقود: لن يُنشر تحديث بلا توقيع');
    console.log('  • update signature skipped (no key, not publishing)');
    return [];
  }
  const version = result.configuration.extraMetadata?.version || require('../package.json').version;
  const sha512 = await sha512File(exe);
  const out = exe + '.sig.json';
  fs.writeFileSync(out, JSON.stringify({ version, file: path.basename(exe), sha512, sig: signUpdate(version, sha512, checkSigningKey(pem)) }, null, 2));
  console.log('  • update signed:', path.basename(out));
  return [out];
};
