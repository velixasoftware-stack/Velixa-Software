/**
 * The lab automation a client actually gets. Chief Admin switches on two
 * master options per client:
 *   autoCollectSample - Auto Sample Collection (+ its Barcode Generation choice)
 *   autoResultEntry   - Auto Result Entry (+ its detailed switches)
 * A master option that is off means its detailed switches are ignored and
 * the client works exactly as before these options existed - whatever the
 * detailed switches happen to hold.
 */
const { Client } = require('../models');

const RESULT_ENTRY_KEYS = [
  'showRefRange', 'autoCalculate', 'prevResultCompare', 'sameResultWarning', 'diffCountCheck',
  'ageBasedRanges', 'genderBasedRanges', 'abnormalFlags', 'defaultResults', 'requireVerification', 'historyDays',
];
const ATTRIBUTES = ['autoCollectSample', 'autoBarcode', 'autoResultEntry', 'demoMode', ...RESULT_ENTRY_KEYS];

// What every client had before: ranges, H/L flags and the full previous-result
// history shown; nothing calculated, defaulted, warned, checked or enforced.
const PREVIOUS_BEHAVIOUR = {
  showRefRange: true,
  autoCalculate: false,
  prevResultCompare: true,
  historyDays: null, // no limit
  sameResultWarning: false,
  diffCountCheck: false,
  ageBasedRanges: true,
  genderBasedRanges: true,
  abnormalFlags: true,
  criticalFlags: false,
  defaultResults: false,
  requireVerification: false,
};

function effectiveLabSettings(client) {
  const c = client || {};
  const autoCollectSample = !!c.autoCollectSample;
  const autoResultEntry = !!c.autoResultEntry;
  const base = {
    autoCollectSample,
    autoResultEntry,
    demoMode: !!c.demoMode, // its own switch - not part of either master option
    // Barcodes are always generated unless Auto Sample Collection's own choice says otherwise.
    autoBarcode: autoCollectSample ? c.autoBarcode !== false : true,
  };
  if (!autoResultEntry) return { ...base, ...PREVIOUS_BEHAVIOUR };
  return {
    ...base,
    showRefRange: c.showRefRange !== false,
    autoCalculate: !!c.autoCalculate,
    prevResultCompare: c.prevResultCompare !== false,
    historyDays: Number(c.historyDays) > 0 ? Number(c.historyDays) : 400,
    sameResultWarning: !!c.sameResultWarning,
    diffCountCheck: !!c.diffCountCheck,
    ageBasedRanges: c.ageBasedRanges !== false,
    genderBasedRanges: c.genderBasedRanges !== false,
    abnormalFlags: c.abnormalFlags !== false,
    criticalFlags: c.abnormalFlags !== false,
    defaultResults: !!c.defaultResults,
    requireVerification: !!c.requireVerification,
  };
}

async function loadLabSettings(clientId, options = {}) {
  const client = await Client.findByPk(clientId, { attributes: ATTRIBUTES, ...options });
  return effectiveLabSettings(client);
}

module.exports = { effectiveLabSettings, loadLabSettings };
