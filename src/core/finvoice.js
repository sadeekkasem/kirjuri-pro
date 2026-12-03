// قراءة الفواتير الإلكترونية Finvoice (XML) مباشرة — أدق وبلا تكلفة ذكاء اصطناعي
const { XMLParser } = require('fast-xml-parser');

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#t', parseTagValue: false, removeNSPrefix: true });

const txt = (v) => {
  if (v == null) return null;
  const s = typeof v === 'object' ? v['#t'] : v;
  return s == null ? null : String(s).trim();
};
const num = (v) => {
  const s = txt(v);
  if (s == null || s === '') return 0;
  return Math.round(Number(s.replace(/\s/g, '').replace(',', '.')) * 100) / 100;
};
const date = (v) => {
  const s = txt(v);
  if (!s) return null;
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
};
const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const yt = (s) => {
  const t = txt(s);
  if (!t) return null;
  const m = t.replace(/\s/g, '').match(/(\d{7})-?(\d)/);
  return m ? `${m[1]}-${m[2]}` : t;
};

function isFinvoice(xml) {
  return /<(\w+:)?Finvoice[\s>]/.test(String(xml).slice(0, 4000));
}

// يرجع نفس شكل ناتج الذكاء الاصطناعي حتى يمر في نفس المسار
function parseFinvoice(xml) {
  const doc = parser.parse(String(xml));
  const f = doc.Finvoice;
  if (!f) throw new Error('ليس ملف Finvoice');
  const seller = f.SellerPartyDetails || {};
  const buyer = f.BuyerPartyDetails || {};
  const inv = f.InvoiceDetails || {};
  const epi = f.EpiDetails || {};
  const typeCode = txt(inv.InvoiceTypeCode) || '';

  const lines = arr(inv.VatSpecificationDetails).map((v) => ({
    description: `ALV ${num(v.VatRatePercent)} %`,
    net: num(v.VatBaseAmount),
    vat_rate: num(v.VatRatePercent),
    vat: num(v.VatRateAmount),
  }));
  const net = num(inv.InvoiceTotalVatExcludedAmount);
  const vat = num(inv.InvoiceTotalVatAmount);
  const gross = num(inv.InvoiceTotalVatIncludedAmount) || Math.round((net + vat) * 100) / 100;
  const iban = txt(epi.EpiPartyDetails?.EpiBeneficiaryPartyDetails?.EpiAccountID) || txt(arr(f.SellerInformationDetails?.SellerAccountDetails)[0]?.SellerAccountID);
  const ref = txt(epi.EpiPaymentInstructionDetails?.EpiRemittanceInfoIdentifier) || txt(inv.AgreementIdentifier);

  return {
    doc_kind: /INV02|HYVITYS/i.test(typeCode) || gross < 0 ? 'credit_note' : 'invoice',
    seller: { name: txt(seller.SellerOrganisationName), y_tunnus: yt(seller.SellerPartyIdentifier), vat_number: txt(seller.SellerOrganisationTaxCode) },
    buyer: { name: txt(buyer.BuyerOrganisationName), y_tunnus: yt(buyer.BuyerPartyIdentifier) },
    invoice_number: txt(inv.InvoiceNumber),
    invoice_date: date(inv.InvoiceDate),
    due_date: date(inv.PaymentTermsDetails?.InvoiceDueDate || arr(inv.PaymentTermsDetails)[0]?.InvoiceDueDate),
    currency: (inv.InvoiceTotalVatIncludedAmount && inv.InvoiceTotalVatIncludedAmount['@AmountCurrencyIdentifier']) || 'EUR',
    iban: iban ? iban.replace(/\s/g, '') : null,
    reference: ref,
    paid: false,
    lines: lines.length ? lines : [{ description: '', net, vat_rate: net ? Math.round((vat / net) * 1000) / 10 : 0, vat }],
    totals: { net, vat, gross },
    client_id: null,
    client_role: null,
    suggested_account: null,
    confidence: {},
    notes: 'فاتورة إلكترونية Finvoice — قُرئت مباشرة بلا ذكاء اصطناعي.',
  };
}

module.exports = { isFinvoice, parseFinvoice };
