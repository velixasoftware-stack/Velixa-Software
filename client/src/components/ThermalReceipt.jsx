import { renderToStaticMarkup } from 'react-dom/server';
import { numberToWords } from '../utils/numberToWords';
import { doctorLabel, patientLabel } from '../utils/format';

// Paper width per format; the printable width leaves the printer's own margins.
export const THERMAL_WIDTH_MM = { THERMAL_80: 80, THERMAL_58: 58 };
export const isThermal = (format) => format === 'THERMAL_80' || format === 'THERMAL_58';

const fmt = (n) => Number(n || 0).toFixed(2);

function when(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// A package prints as one line at its price with its tests under it, as on the A4 bill.
function lines(items) {
  const out = [];
  const pkgs = new Map();
  for (const item of items) {
    if (!item.Package) { out.push({ type: 'test', item }); continue; }
    if (!pkgs.has(item.Package.id)) {
      const line = { type: 'package', pkg: item.Package, items: [] };
      pkgs.set(item.Package.id, line);
      out.push(line);
    }
    pkgs.get(item.Package.id).items.push(item);
  }
  return out;
}

function Row({ label, value, bold }) {
  return (
    <div className={`tr-row${bold ? ' tr-bold' : ''}`}><span>{label}</span><span>{value}</span></div>
  );
}

/**
 * The Bill Receipt for a thermal roll printer (80 mm / 58 mm): one narrow
 * column, black only, no borders or images - the same bill details and money
 * figures as the A4 receipt (BillReceiptSheet).
 */
export default function ThermalReceipt({ bill }) {
  const c = bill.Client || {};
  const brandName = c.brandingName || c.clientName;
  const contact = [c.brandingAddress || c.address, c.brandingMobile || c.mobile].filter(Boolean);
  const m = bill.money || null;
  const hasCancelled = bill.BillItems.some((i) => i.status === 'CANCELLED');
  const useActive = hasCancelled && bill.activeDiscount != null;
  const discount = m ? m.billingDiscount : Number(useActive ? bill.activeDiscount : bill.discount);
  const tax = m ? m.tax : Number(useActive ? bill.activeTax : bill.taxAmount);
  const billAmount = m ? m.billAmount : Number(bill.paidAmount) + Number(bill.dueAmount);
  const received = m ? m.paidByPatient : (bill.payorId ? 0 : Number(bill.paidAmount));
  const due = m ? m.due : Number(bill.dueAmount);
  const mode = bill.paymentMode || (bill.Payor ? 'Credit (billed to payor)' : '-');

  return (
    <div className="thermal-receipt">
      <div className="tr-center tr-name">{brandName}</div>
      {contact.map((l, i) => <div key={i} className="tr-center tr-small">{l}</div>)}
      <div className="tr-rule" />
      <div className="tr-center tr-title">BILL RECEIPT</div>
      <div className="tr-rule" />
      <Row label="Bill No" value={bill.billNo} />
      <Row label="Date" value={when(bill.createdAt)} />
      <Row label="Name" value={patientLabel(bill.Patient)} />
      <Row label="UMR" value={bill.Patient?.umr || '-'} />
      <Row label="Age/Sex" value={`${bill.Patient?.age ?? '-'} ${(bill.Patient?.ageUnit || 'Years').charAt(0)} / ${bill.Patient?.gender || '-'}`} />
      {bill.Patient?.mobile && <Row label="Mobile" value={bill.Patient.mobile} />}
      <Row label="Ref By" value={doctorLabel(bill.ReferralDoctor?.name) || '-'} />
      {bill.Payor?.name && <Row label="Client" value={bill.Payor.name} />}
      <div className="tr-rule" />
      <div className="tr-row tr-bold"><span>Test</span><span>Amount</span></div>
      <div className="tr-rule-thin" />
      {lines(bill.BillItems).map((line, i) => {
        if (line.type === 'package') {
          const cancelled = line.items.every((it) => it.status === 'CANCELLED');
          return (
            <div key={`p${i}`}>
              <div className={`tr-row${cancelled ? ' tr-cancel' : ''}`}>
                <span>{i + 1}. {line.pkg.packageName} (Pkg)</span>
                <span>{fmt(line.items.reduce((s, it) => s + Number(it.price), 0))}</span>
              </div>
              {line.items.map((it) => (
                <div key={it.id} className={`tr-sub${it.status === 'CANCELLED' ? ' tr-cancel' : ''}`}>- {it.TestMaster?.testName}</div>
              ))}
            </div>
          );
        }
        const { item } = line;
        return (
          <div key={item.id} className={`tr-row${item.status === 'CANCELLED' ? ' tr-cancel' : ''}`}>
            <span>{i + 1}. {item.TestMaster?.testName}{item.status === 'CANCELLED' ? ' (Cancelled)' : ''}</span>
            <span>{fmt(item.price)}</span>
          </div>
        );
      })}
      <div className="tr-rule" />
      <Row label="Total" value={fmt(m ? m.gross : bill.totalAmount)} />
      {Number(discount) > 0 && <Row label="Discount" value={`-${fmt(discount)}`} />}
      {Number(tax) > 0 && <Row label={`GST (${Number(bill.gstPercent)}%)`} value={fmt(tax)} />}
      <Row label="Bill Amount" value={fmt(billAmount)} bold />
      {m?.postDiscount > 0 && <Row label="Post-Bill Discount" value={`-${fmt(m.postDiscount)}`} />}
      {m?.credit ? (
        <Row label={`Billed to ${m.credit.payorName}`} value={fmt(m.credit.amount)} />
      ) : (
        <Row label="Paid" value={fmt(received)} bold />
      )}
      {m?.refunded > 0 && <Row label="Refunded" value={`-${fmt(m.refunded)}`} />}
      {Number(due) > 0 && <Row label="Due" value={fmt(due)} bold />}
      {Array.isArray(bill.payments) && bill.payments.length > 1
        ? bill.payments.map((p, i) => <Row key={i} label={`Paid by ${p.mode}`} value={fmt(p.amount)} />)
        : <Row label="Payment Mode" value={mode} />}
      {bill.transactionNumber && <Row label="Txn No" value={bill.transactionNumber} />}
      {Number(received) > 0 && (
        <>
          <div className="tr-rule-thin" />
          <div className="tr-small">Received with thanks Rs. {fmt(received)}/-</div>
          <div className="tr-small tr-bold">{numberToWords(received).toUpperCase()} ONLY</div>
        </>
      )}
      {bill.remarks && <div className="tr-small">Remarks: {bill.remarks}</div>}
      <div className="tr-rule" />
      <div className="tr-center tr-small">Thank you. Get well soon.</div>
    </div>
  );
}

// Plain CSS for the printed receipt (the print frame doesn't load the app's stylesheet).
function thermalCss(widthMm) {
  const fs = widthMm <= 58 ? 11 : 12;
  return `
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; }
body { width: ${widthMm}mm; padding: 2mm ${widthMm <= 58 ? 1.5 : 3}mm 6mm; color: #000;
  font-family: Arial, Helvetica, sans-serif; font-size: ${fs}px; line-height: 1.3; }
.tr-center { text-align: center; }
.tr-name { font-size: ${fs + 4}px; font-weight: 800; }
.tr-title { font-weight: 800; letter-spacing: 1px; }
.tr-small { font-size: ${fs - 1}px; }
.tr-bold { font-weight: 800; }
.tr-row { display: flex; justify-content: space-between; gap: 6px; }
.tr-row span:first-child { flex: 1; overflow-wrap: anywhere; }
.tr-row span:last-child { text-align: right; white-space: nowrap; }
.tr-sub { padding-left: 10px; font-size: ${fs - 1}px; }
.tr-cancel { text-decoration: line-through; }
.tr-rule { border-top: 1px dashed #000; margin: 4px 0; }
.tr-rule-thin { border-top: 1px dotted #000; margin: 3px 0; }
`;
}

/**
 * Prints the thermal receipt straight away - no preview page: the receipt is
 * laid out in a hidden frame sized to the roll and sent to the printer. With
 * Chrome started in kiosk-printing mode the browser's print window is skipped
 * too and it goes straight to the default (thermal) printer.
 */
export function printThermalReceipt(bill, format) {
  const widthMm = THERMAL_WIDTH_MM[format] || 80;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Bill ${bill.billNo}</title><style>${thermalCss(widthMm)}</style></head><body>${renderToStaticMarkup(<ThermalReceipt bill={bill} />)}</body></html>`;
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${widthMm + 10}mm;height:10px;border:0;`;
  document.body.appendChild(frame);
  const doc = frame.contentWindow.document;
  doc.open();
  doc.write(html);
  doc.close();
  const go = () => {
    // The page must be the roll's width and exactly as long as the receipt;
    // without a real size the browser falls back to A4.
    const heightMm = Math.ceil((doc.documentElement.scrollHeight * 25.4) / 96) + 4;
    const page = doc.createElement('style');
    page.textContent = `@page { size: ${widthMm}mm ${heightMm}mm; margin: 0; }`;
    doc.head.appendChild(page);
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => frame.remove(), 60000);
  };
  // Give the frame a moment to lay out before printing.
  setTimeout(go, 250);
}

/** An on-screen preview of the thermal receipt, at roll width. */
export function ThermalPreview({ bill, format }) {
  const widthMm = THERMAL_WIDTH_MM[format] || 80;
  return (
    <div className="thermal-preview" style={{ width: `${widthMm}mm` }}>
      <style>{thermalCss(widthMm).replace(/@page[^}]*}/, '').replace(/html, body[^}]*}/, '').replace(/body \{/, '.thermal-preview {')}</style>
      <ThermalReceipt bill={bill} />
    </div>
  );
}
