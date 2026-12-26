/**
 * Patient / order details box at the top of every report page - the fields
 * Chief Admin can show per client, in sequence and column (left/right).
 * The first 8 are the standard layout, used when nothing is set.
 * Keep in step with server/src/utils/reportFields.js.
 */
export const REPORT_FIELDS = [
  { key: 'patientName', label: 'Patient Name', side: 'L', standard: true },
  { key: 'ageGender', label: 'Age / Gender', side: 'L', standard: true },
  { key: 'umr', label: 'UMR', side: 'L', standard: true },
  { key: 'referredBy', label: 'Referred By', side: 'L', standard: true },
  { key: 'orderId', label: 'Order ID', side: 'R', standard: true },
  { key: 'orderDate', label: 'Order Date', side: 'R', standard: true },
  { key: 'collectionDate', label: 'Collection Date', side: 'R', standard: true },
  { key: 'reportDate', label: 'Report Date', side: 'R', standard: true },
  { key: 'mobile', label: 'Mobile', side: 'L' },
  { key: 'email', label: 'Email', side: 'L' },
  { key: 'address', label: 'Address', side: 'L' },
  { key: 'payor', label: 'Payor / Corporate', side: 'L' },
  { key: 'barcode', label: 'Barcode / Sample ID', side: 'R' },
  { key: 'receivedDate', label: 'Received Date', side: 'R' },
  { key: 'resultDate', label: 'Result Entry Date', side: 'R' },
  { key: 'verifiedDate', label: 'Verified Date', side: 'R' },
];

export const STANDARD_REPORT_FIELDS = REPORT_FIELDS.filter((f) => f.standard).map(({ key, side }) => ({ key, side }));

const LABELS = new Map(REPORT_FIELDS.map((f) => [f.key, f.label]));
export const reportFieldLabel = (key) => LABELS.get(key) || key;

/** Saved list (JSON text) -> [{ key, side }], or the standard list. */
export function parseReportFields(stored) {
  try {
    const list = stored ? JSON.parse(stored) : null;
    if (Array.isArray(list) && list.length && list.every((f) => LABELS.has(f?.key) && ['L', 'R'].includes(f.side))) return list;
  } catch { /* fall back to standard */ }
  return STANDARD_REPORT_FIELDS;
}

/** Fields in one column order -> table rows [[left, right], ...] (either may be null). */
export function reportFieldRows(fields) {
  const left = fields.filter((f) => f.side === 'L');
  const right = fields.filter((f) => f.side === 'R');
  return Array.from({ length: Math.max(left.length, right.length) }, (_, i) => [left[i] || null, right[i] || null]);
}
