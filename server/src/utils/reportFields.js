/**
 * Patient / order details box at the top of every report page - which fields
 * show, in what sequence and in which column, set per client by Chief Admin
 * (Client.reportHeaderFields). Nothing set = the standard 8 fields below, in
 * the standard layout. Keep in step with client/src/utils/reportFields.js.
 */
const REPORT_FIELDS = [
  // key, label, standard column (L/R) - the first 8 are the standard layout.
  { key: 'patientName', label: 'Patient Name', side: 'L', standard: true },
  { key: 'ageGender', label: 'Age / Gender', side: 'L', standard: true },
  { key: 'umr', label: 'UMR', side: 'L', standard: true },
  { key: 'referredBy', label: 'Referred By', side: 'L', standard: true },
  { key: 'orderId', label: 'Order ID', side: 'R', standard: true },
  { key: 'orderDate', label: 'Order Date', side: 'R', standard: true },
  { key: 'collectionDate', label: 'Collection Date', side: 'R', standard: true },
  { key: 'reportDate', label: 'Report Date', side: 'R', standard: true },
  // Optional - off unless Chief Admin adds them for the client.
  { key: 'mobile', label: 'Mobile', side: 'L' },
  { key: 'email', label: 'Email', side: 'L' },
  { key: 'address', label: 'Address', side: 'L' },
  { key: 'payor', label: 'Payor / Corporate', side: 'L' },
  { key: 'barcode', label: 'Barcode / Sample ID', side: 'R' },
  { key: 'receivedDate', label: 'Received Date', side: 'R' },
  { key: 'resultDate', label: 'Result Entry Date', side: 'R' },
  { key: 'verifiedDate', label: 'Verified Date', side: 'R' },
];
const BY_KEY = new Map(REPORT_FIELDS.map((f) => [f.key, f]));
const STANDARD = REPORT_FIELDS.filter((f) => f.standard).map(({ key, side }) => ({ key, side }));

/** Checks a list from Chief Admin: [{ key, side }] in display order. Returns an error text or null. */
function reportFieldsError(fields) {
  if (!Array.isArray(fields) || fields.length === 0) return 'Select at least one field';
  const seen = new Set();
  for (const f of fields) {
    if (!BY_KEY.has(f?.key)) return `Unknown field "${f?.key}"`;
    if (!['L', 'R'].includes(f.side)) return 'Each field must be in the Left or Right column';
    if (seen.has(f.key)) return `"${BY_KEY.get(f.key).label}" is listed twice`;
    seen.add(f.key);
  }
  return null;
}

/** The client's fields ([{ key, label, side }], in order) - the standard ones when none (or an invalid list) is saved. */
function resolveReportFields(stored) {
  let list = null;
  try { list = stored ? JSON.parse(stored) : null; } catch { list = null; }
  if (!list || reportFieldsError(list)) list = STANDARD;
  return list.map(({ key, side }) => ({ key, side, label: BY_KEY.get(key).label }));
}

module.exports = { REPORT_FIELDS, STANDARD_REPORT_FIELDS: STANDARD, reportFieldsError, resolveReportFields };
