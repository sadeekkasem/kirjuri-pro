// اختبارات 0.9: الأمان — توقيع التحديثات، حقن CSV، تثبيت فترة التجربة
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const SIG = require('../src/core/updsig');
const T = require('../src/core/trial');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kjr9-'));
  const exe = path.join(dir, 'Kirjuri-Pro-Setup-0.9.0.exe');
  fs.writeFileSync(exe, crypto.randomBytes(200000));
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }), pub = publicKey.export({ type: 'spki', format: 'pem' });
  const sha = await SIG.sha512File(exe);
  const doc = { version: '0.9.0', sha512: sha, sig: SIG.signUpdate('0.9.0', sha, pem) };
  assert.strictEqual(await SIG.verifyUpdate(exe, '0.9.0', doc, pub), true);
  await assert.rejects(SIG.verifyUpdate(exe, '0.9.0', doc), /غير صحيح/); // موقّع بمفتاح غير مفتاح التطبيق
  await assert.rejects(SIG.verifyUpdate(exe, '0.9.1', doc, pub), /بلا توقيع/); // نسخة أخرى
  await assert.rejects(SIG.verifyUpdate(exe, '0.9.0', null, pub), /بلا توقيع/);
  fs.appendFileSync(exe, 'x'); // ملف معدّل بعد التوقيع
  await assert.rejects(SIG.verifyUpdate(exe, '0.9.0', doc, pub), /لا يطابق/);
  assert.ok(SIG.UPDATE_PUBLIC_KEY.includes('BEGIN PUBLIC KEY'));
  console.log('✓ التحديث لا يُقبل إلا بتوقيع صحيح وملف مطابق');

  // حقن CSV
  const src = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
  const fn = new Function(src.match(/function csvCell\(v\) \{[\s\S]*?\n\}/)[0] + '; return csvCell;')();
  assert.strictEqual(fn('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.strictEqual(fn('+cmd'), '"\'+cmd"');
  assert.strictEqual(fn('@SUM(A1)'), '"\'@SUM(A1)"');
  assert.strictEqual(fn('-12,50'), '"-12,50"');
  assert.strictEqual(fn(-12.5), '"-12.5"');
  assert.strictEqual(fn('Kauppa Oy'), '"Kauppa Oy"');
  console.log('✓ تصدير CSV آمن من المعادلات الخبيثة');

  // فترة التجربة: حذف بيانات التطبيق لا يعيدها
  const files = [path.join(dir, 'a', '.install'), path.join(dir, 'b', '.kirjuri')];
  const mk = (v) => { const m = { trial_start: v }; return { getSetting: (k) => m[k], setSetting: (k, x) => { m[k] = x; }, m }; };
  const s1 = mk('2026-10-01');
  assert.strictEqual(T.anchorTrial(s1, files, '2026-12-03', { registry: false }), '2026-10-01');
  const fresh = mk(undefined); // المستخدم حذف مجلد البيانات
  assert.strictEqual(T.anchorTrial(fresh, files, '2026-12-03', { registry: false }), '2026-10-01');
  assert.strictEqual(fresh.m.trial_start, '2026-10-01');
  fs.writeFileSync(files[0], '2026-12-01.0000000000000000'); fs.writeFileSync(files[1], 'garbage');
  const s3 = mk(undefined);
  assert.strictEqual(T.anchorTrial(s3, files, '2026-12-03', { registry: false }), '2026-12-03'); // قيم معدّلة يدوياً تُتجاهل
  assert.strictEqual(T.unpack(T.pack('2026-01-02')), '2026-01-02');
  console.log('✓ بداية التجربة محفوظة في أكثر من مكان وموقّعة');
  console.log('\nكل اختبارات 0.9 نجحت');
})().catch((e) => { console.error('✗', e); process.exit(1); });
