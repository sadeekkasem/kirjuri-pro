// دليل حسابات افتراضي مبسّط على نمط tililuettelo الفنلندي — قابل للتعديل لكل عميل
const DEFAULT_ACCOUNTS = [
  { number: '1000', fi: 'Aineettomat oikeudet', ar: 'أصول غير ملموسة (برامج، حقوق)', type: 'asset' },
  { number: '1050', fi: 'Rakennukset', ar: 'المباني', type: 'asset' },
  { number: '1100', fi: 'Koneet ja kalusto', ar: 'الآلات والمعدات والأثاث', type: 'asset' },
  { number: '1500', fi: 'Varasto', ar: 'المخزون', type: 'asset' },
  { number: '1700', fi: 'Myyntisaamiset', ar: 'ذمم العملاء (مدينون)', type: 'asset' },
  { number: '1763', fi: 'Ostojen ALV-saaminen', ar: 'ضريبة المشتريات القابلة للخصم', type: 'asset' },
  { number: '1900', fi: 'Kassa', ar: 'الصندوق', type: 'asset' },
  { number: '1910', fi: 'Pankkitili', ar: 'الحساب البنكي', type: 'asset' },
  { number: '2000', fi: 'Oma pääoma', ar: 'رأس المال', type: 'equity' },
  { number: '2251', fi: 'Yksityisotot', ar: 'المسحوبات الشخصية', type: 'equity' },
  { number: '2370', fi: 'Edellisten tilikausien voitto', ar: 'الأرباح المحتجزة', type: 'equity' },
  { number: '2871', fi: 'Ostovelat', ar: 'ذمم الموردين (دائنون)', type: 'liability' },
  { number: '2905', fi: 'Palkkavelat', ar: 'رواتب مستحقة الدفع', type: 'liability' },
  { number: '2910', fi: 'Ennakonpidätysvelka', ar: 'ضريبة مقتطعة من الرواتب', type: 'liability' },
  { number: '2915', fi: 'Sairausvakuutusmaksuvelka', ar: 'اشتراك التأمين الصحي المستحق', type: 'liability' },
  { number: '2920', fi: 'TyEL-vakuutusmaksuvelka', ar: 'اشتراك التقاعد المستحق', type: 'liability' },
  { number: '2925', fi: 'Työttömyysvakuutusmaksuvelka', ar: 'اشتراك تأمين البطالة المستحق', type: 'liability' },
  { number: '2926', fi: 'Tapaturma- ja ryhmähenkivakuutusvelka', ar: 'تأمين الحوادث والحياة المستحق', type: 'liability' },
  { number: '2937', fi: 'Myynnin ALV', ar: 'ضريبة المبيعات المستحقة', type: 'liability' },
  { number: '2939', fi: 'ALV-velka', ar: 'تسوية ضريبة القيمة المضافة', type: 'liability' },
  { number: '2950', fi: 'Siirtovelat', ar: 'مستحقات', type: 'liability' },
  { number: '3000', fi: 'Myynti 25,5 %', ar: 'المبيعات 25.5%', type: 'revenue' },
  { number: '3010', fi: 'Myynti 13,5 %', ar: 'المبيعات 13.5%', type: 'revenue' },
  { number: '3020', fi: 'Myynti 10 %', ar: 'المبيعات 10%', type: 'revenue' },
  { number: '3050', fi: 'Myynti 0 %', ar: 'المبيعات المعفاة 0%', type: 'revenue' },
  { number: '4000', fi: 'Ostot', ar: 'المشتريات (بضاعة ومواد)', type: 'expense' },
  { number: '5000', fi: 'Palkat', ar: 'الرواتب', type: 'expense' },
  { number: '5090', fi: 'Luontoisetujen vastatili', ar: 'مقابل المزايا العينية', type: 'expense' },
  { number: '6100', fi: 'Eläkekulut', ar: 'تكاليف التقاعد', type: 'expense' },
  { number: '6400', fi: 'Muut henkilösivukulut', ar: 'تكاليف موظفين أخرى', type: 'expense' },
  { number: '6800', fi: 'Suunnitelman mukaiset poistot', ar: 'الإهلاك', type: 'expense' },
  { number: '7000', fi: 'Vuokrat', ar: 'الإيجار', type: 'expense' },
  { number: '7100', fi: 'Sähkö ja vesi', ar: 'الكهرباء والماء', type: 'expense' },
  { number: '7300', fi: 'Ajoneuvokulut', ar: 'مصاريف المركبات', type: 'expense' },
  { number: '7500', fi: 'Puhelin ja internet', ar: 'الهاتف والإنترنت', type: 'expense' },
  { number: '7600', fi: 'Kirjanpito', ar: 'المحاسبة والتدقيق', type: 'expense' },
  { number: '7650', fi: 'Pankkikulut', ar: 'مصاريف بنكية', type: 'expense' },
  { number: '7700', fi: 'Markkinointi', ar: 'التسويق والإعلان', type: 'expense' },
  { number: '7800', fi: 'Vakuutukset', ar: 'التأمين', type: 'expense' },
  { number: '7850', fi: 'Toimistotarvikkeet', ar: 'اللوازم المكتبية', type: 'expense' },
  { number: '7900', fi: 'Ohjelmistot ja ATK', ar: 'البرمجيات والحاسوب', type: 'expense' },
  { number: '7950', fi: 'Edustuskulut', ar: 'مصاريف الضيافة', type: 'expense', vatDeductible: false },
  { number: '7990', fi: 'Muut kulut', ar: 'مصاريف أخرى', type: 'expense' },
  { number: '8500', fi: 'Rahoituskulut', ar: 'مصاريف مالية (فوائد)', type: 'expense' },
  { number: '9900', fi: 'Tuloverot', ar: 'ضريبة الدخل', type: 'expense' },
];

// حسابات النظام التي يعتمد عليها الترحيل الآلي
const SYS = {
  receivables: '1700',
  vatInput: '1763',
  bank: '1910',
  payables: '2871',
  vatOutput: '2937',
  purchases: '4000',
  otherExpense: '7990',
};

function salesAccountForRate(rate) {
  const r = Number(rate);
  if (r >= 24) return '3000';
  if (r >= 13) return '3010';
  if (r >= 9) return '3020';
  return '3050';
}

module.exports = { DEFAULT_ACCOUNTS, SYS, salesAccountForRate };
