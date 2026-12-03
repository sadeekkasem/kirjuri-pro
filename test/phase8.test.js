// اختبارات 0.8: إصدار التراخيص للمالك
const assert = require('assert');
const crypto = require('crypto');
const L = require('../src/core/license');

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const pub = publicKey.export({ type: 'spki', format: 'pem' });

assert.throws(() => L.checkPrivateKey('not a key'), /ليس ملف مفتاح/);
assert.throws(() => L.checkPrivateKey(pem), /لا يطابق/); // مفتاح غريب لا يطابق التطبيق
console.log('✓ رفض أي مفتاح خاص لا يطابق التطبيق');

assert.strictEqual(L.addMonths('2026-01-31', 1), '2026-02-28');
assert.strictEqual(L.addMonths('2026-12-03', 12), '2027-12-03');
assert.strictEqual(L.addMonths('2024-02-29', 12), '2025-02-28');
const { payload, key } = L.issueLicense({ name: ' Tilitoimisto Testi ', email: 'Info@Testi.fi', plan: 'pro', months: 12 }, pem, '2026-12-03');
assert.deepStrictEqual([payload.name, payload.email, payload.plan, payload.expires], ['Tilitoimisto Testi', 'info@testi.fi', 'pro', '2027-12-03']);
const parsed = L.parseLicense(key, pub);
assert.strictEqual(parsed.id, payload.id);
assert.throws(() => L.parseLicense(key), /غير صالح|التوقيع/); // موقّع بمفتاح آخر → لا يقبله التطبيق
assert.strictEqual(L.issueLicense({ name: 'X', plan: 'office', months: 0 }, pem).payload.expires, null);
assert.throws(() => L.issueLicense({ name: '', plan: 'pro', months: 12 }, pem), /اسم العميل/);
assert.throws(() => L.issueLicense({ name: 'X', plan: 'gold', months: 12 }, pem), /خطة/);
assert.throws(() => L.issueLicense({ name: 'X', email: 'bad', plan: 'pro', months: 12 }, pem), /الإيميل/);
const rn = L.issueLicense({ name: 'X', plan: 'pro', months: 12 }, pem, '2026-12-03', '2027-01-15').payload;
assert.deepStrictEqual([rn.issued, rn.expires], ['2026-12-03', '2028-01-15']); // التجديد يبدأ من نهاية القديم
console.log('✓ إصدار مفتاح بالاسم والإيميل والخطة والمدة');

const fakeStore = (val) => ({ getSetting: (k) => (k === 'license_key' ? val : k === 'trial_start' ? '2026-12-01' : null), setSetting() {} });
assert.strictEqual(L.isOwner(fakeStore(null)), false);
assert.strictEqual(L.isOwner(fakeStore('KJR1-eyJpZCI6IjJmOGUxZjU1N2RlNCIsIm5hbWUiOiJTYWRlZWsgVHJhYmxzaWEiLCJlbWFpbCI6InNhZGVlay5sYXNrdUBnbWFpbC5jb20iLCJwbGFuIjoib2ZmaWNlIiwiZXhwaXJlcyI6bnVsbCwiaXNzdWVkIjoiMjAyNi0xMi0wMiJ9.-wBk1ClYwTXxGD_kQST8RPRC31sklzUN6n-5V-kUvyQA9tNWcPfKWI_AUHsx8pr3qPfOTKd-BPbMaZIkkyd1AA')), true);
console.log('✓ صفحة الإصدار للمالك فقط');
console.log('\nكل اختبارات 0.8 نجحت');
