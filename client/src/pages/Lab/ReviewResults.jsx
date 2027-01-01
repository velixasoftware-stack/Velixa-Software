import { useEffect, useMemo, useState } from 'react';
import api from '../../api/client';
import { RemarksContent, parseRemarksTable } from '../../components/Remarks';
import { SuggestionSelect } from '../../components/ResultSuggestions';
import Sparkline from '../../components/Sparkline';
import { evaluateFormula, ageInYears, differentialTotal } from '../../utils/formula';

// 'H' above the normal range, 'L' below it, null when in range or not numeric.
function rangeFlag(value, low, high) {
  const v = Number(value);
  if (value === '' || value == null || Number.isNaN(v) || low == null || high == null) return null;
  const l = Number(low);
  const h = Number(high);
  if (Number.isNaN(l) || Number.isNaN(h)) return null;
  if (v > h) return 'H';
  if (v < l) return 'L';
  return null;
}

// With Critical limits set on the parameter (Masters): 'CL' / 'CH' beyond
// them, else the normal-range 'L' / 'H'. null when in range or not numeric.
function resultFlag(value, p, withCritical) {
  const v = Number(value);
  if (withCritical && value !== '' && value != null && !Number.isNaN(v)) {
    const cl = p.criticalLow != null && p.criticalLow !== '' ? Number(p.criticalLow) : NaN;
    const ch = p.criticalHigh != null && p.criticalHigh !== '' ? Number(p.criticalHigh) : NaN;
    if (!Number.isNaN(cl) && v < cl) return 'CL';
    if (!Number.isNaN(ch) && v > ch) return 'CH';
  }
  return rangeFlag(value, p.normalRangeLow, p.normalRangeHigh);
}
const FLAG_LABEL = {
  H: ['▲ H', 'High - above normal range'],
  L: ['▼ L', 'Low - below normal range'],
  CH: ['▲▲ CRITICAL', 'Critical high - above the critical limit'],
  CL: ['▼▼ CRITICAL', 'Critical low - below the critical limit'],
};

// Same-result warning: a typed number that exactly repeats the patient's
// previous value of the parameter (text results such as "Negative" repeat normally).
function sameAsPrevious(value, prev) {
  const v = (value ?? '').toString().trim();
  return !!(prev && v !== '' && !Number.isNaN(Number(v)) && v === (prev.value ?? '').toString().trim());
}

function formatShortDate(iso) {
  return iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' }) : '';
}

// Delta check: change from this patient's previous released value of the same
// parameter. null when either side isn't a number.
function deltaOf(current, previous) {
  const c = Number(current);
  const p = Number(previous);
  if (current === '' || current == null || previous == null || previous === '' || Number.isNaN(c) || Number.isNaN(p)) return null;
  const diff = c - p;
  return { diff, pct: p !== 0 ? (diff / Math.abs(p)) * 100 : null };
}

// Shared column widths: the heading row is drawn once at the top and every
// test's table reuses these, so all of them line up under that one heading.
function ResultCols() {
  return (
    <colgroup>
      <col style={{ width: '32%' }} /><col style={{ width: '26%' }} /><col style={{ width: '17%' }} />
      <col style={{ width: '11%' }} /><col style={{ width: '14%' }} />
    </colgroup>
  );
}

function formatNumber(n) {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '');
}

function paramsFor(sample) {
  return sample.BillItem?.TestMaster?.ParameterMasters || [];
}

// Interpretation parameters are free-text commentary, not a measured result -
// leaving one blank shouldn't block a test from counting as complete and
// auto-verifying on save.
function requiredParamsFor(sample) {
  return paramsFor(sample).filter((p) => !p.isInterpretation);
}

function testNameOf(sample) {
  return sample.BillItem?.TestMaster?.testName || 'Test';
}

function initialValuesFor(sample) {
  const values = {};
  for (const r of sample.Results || []) values[r.parameterId] = r.value;
  return values;
}

// Default Results (Chief Admin setting): a test opened for the first time
// starts with each text parameter's master default (e.g. "Pale yellow").
function startingValuesFor(sample, useDefaults) {
  const values = initialValuesFor(sample);
  if (useDefaults && !(sample.Results || []).length) {
    for (const p of paramsFor(sample)) if (p.defaultResult) values[p.id] = p.defaultResult;
  }
  return values;
}

function formatAge(age, ageUnit) {
  if (age == null || age === '') return '';
  if (ageUnit === 'Months') return `${age}mo`;
  if (ageUnit === 'Days') return `${age}d`;
  return `${age}y`;
}

/**
 * Full-screen result entry + review/verify panel for one bill's tests -
 * the same screen opens whichever of "Results" or "Verify" was clicked on a
 * test, since both are really "look at this test's values and confirm them".
 */
export default function ReviewResults({ group, focusSampleId, onClose, onSaved, needReceive = false, labAuto = {} }) {
  // With the Barcode Received step, a collected sample isn't open for results until it's received.
  const eligibleSamples = useMemo(
    () => group.samples.filter((s) => (needReceive ? ['RECEIVED', 'RESULT_ENTERED', 'VERIFIED'] : ['COLLECTED', 'RECEIVED', 'RESULT_ENTERED', 'VERIFIED']).includes(s.status)),
    [group, needReceive],
  );

  const [values, setValues] = useState(() => {
    const v = {};
    for (const s of eligibleSamples) v[s.id] = startingValuesFor(s, labAuto.defaultResults);
    return v;
  });
  const [savedValues] = useState(() => {
    const v = {};
    for (const s of eligibleSamples) v[s.id] = initialValuesFor(s);
    return v;
  });
  const [checked, setChecked] = useState(() => {
    const set = new Set();
    for (const s of eligibleSamples) {
      // Pre-check every test that already has at least one value entered.
      const anyEntered = requiredParamsFor(s).some((p) => (initialValuesFor(s)[p.id] || '').toString().trim() !== '');
      if (anyEntered) set.add(s.id);
    }
    // Whichever test "Results"/"Verify" was clicked on should already be
    // showing when the screen opens, not require an extra click to check it.
    if (focusSampleId && eligibleSamples.some((s) => s.id === focusSampleId)) set.add(focusSampleId);
    return set;
  });
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState(''); // '' | 'saving' | 'verifying' | 'releasing' - drives the footer button's label while busy
  const [error, setError] = useState('');
  const [previous, setPrevious] = useState({}); // parameterId -> { value, date, isAbnormal, billNo }
  // Per-test remarks: sampleId -> { text, big }. "big" = the large multi-line
  // box (interpretation / pasted table) instead of the one-line box.
  const [remarks, setRemarks] = useState(() => Object.fromEntries(
    eligibleSamples.map((s) => [s.id, { text: s.remarks || '', big: !!s.remarksBig }]),
  ));
  const [savedRemarks] = useState(() => Object.fromEntries(
    eligibleSamples.map((s) => [s.id, s.remarks || '']),
  ));

  function setRemarkText(sampleId, text) {
    setRemarks((r) => ({ ...r, [sampleId]: { ...r[sampleId], text } }));
  }
  function setRemarkBig(sampleId, big) {
    setRemarks((r) => ({ ...r, [sampleId]: { ...r[sampleId], big } }));
  }

  useEffect(() => {
    api.get(`/lab/bills/${group.billId}/previous-results`)
      .then(({ data }) => setPrevious(data || {}))
      .catch(() => {}); // delta is a nice-to-have - entry works without it
  }, [group.billId]);

  const patientAge = ageInYears(group.patient?.age, group.patient?.ageUnit);
  const isCalc = (p) => !!(labAuto.autoCalculate && p.formula);
  // The values as they will be saved: typed ones plus, with Auto Calculation,
  // every calculated parameter worked out from them (the server does the same).
  function valuesOf(sample) {
    const vals = { ...(values[sample.id] || {}) };
    const calc = paramsFor(sample).filter(isCalc);
    for (let pass = 0; pass < 3 && calc.length; pass += 1) {
      for (const p of calc) vals[p.id] = evaluateFormula(p.formula, (id) => vals[id], patientAge, p.formulaDecimals ?? 2) ?? '';
    }
    return vals;
  }
  // Differential Count Check: the entered % of a test's differential parameters.
  function diffOf(sample) {
    if (!labAuto.diffCountCheck) return null;
    const diff = paramsFor(sample).filter((p) => p.isDifferential);
    if (!diff.length) return null;
    const vals = valuesOf(sample);
    return differentialTotal(diff.map((p) => vals[p.id]));
  }

  function enteredCount(sample) {
    const params = requiredParamsFor(sample);
    const vals = valuesOf(sample);
    const filled = params.filter((p) => (vals[p.id] || '').toString().trim() !== '').length;
    return { filled, total: params.length };
  }

  function setValue(sampleId, parameterId, value) {
    setError('');
    setValues((v) => ({ ...v, [sampleId]: { ...v[sampleId], [parameterId]: value } }));
  }

  // Demo / training client only (the server refuses everyone else): fills
  // every EMPTY parameter of the checked tests with a random value inside the
  // patient's normal range (normal text for text parameters). Nothing is saved
  // until the technician saves; reports carry the DEMO watermark.
  const [demoBusy, setDemoBusy] = useState(null); // 'all' or the sample id being filled
  // targets: one test (its own button) or every ticked test (top button).
  async function autoPopulateDemo(targets = checkedSamples, key = 'all') {
    if (demoBusy || targets.length === 0) return;
    setDemoBusy(key);
    setError('');
    try {
      const filled = await Promise.all(targets.map((s) => api.post(`/lab/samples/${s.id}/demo-values`).then(({ data }) => [s.id, data.values || {}])));
      setValues((v) => {
        const next = { ...v };
        for (const [sampleId, demo] of filled) {
          const current = { ...(next[sampleId] || {}) };
          for (const [pid, value] of Object.entries(demo)) {
            if ((current[pid] ?? '').toString().trim() === '') current[pid] = value;
          }
          next[sampleId] = current;
        }
        return next;
      });
    } catch (err) {
      setError(err.response?.data?.message || 'Could not auto populate');
    } finally {
      setDemoBusy(null);
    }
  }

  function toggleChecked(sampleId) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(sampleId)) next.delete(sampleId); else next.add(sampleId);
      return next;
    });
  }

  function toggleSelectAll() {
    setChecked((prev) => (prev.size === eligibleSamples.length ? new Set() : new Set(eligibleSamples.map((s) => s.id))));
  }

  const checkedSamples = eligibleSamples.filter((s) => checked.has(s.id));
  // Parameters are NOT mandatory: a test with 10 parameters can be verified
  // and released with only the ones actually done filled in - empty ones are
  // simply left off the report. A test only needs at least one value (or a
  // remark, for an interpretation-only test) to count as ready.
  function isComplete(s) {
    const c = enteredCount(s);
    if (c.total === 0) return true; // interpretation-only test
    // A master default left as it is doesn't count - at least one value must be typed in.
    const vals = valuesOf(s);
    return requiredParamsFor(s).some((p) => (vals[p.id] || '').toString().trim() !== ''
      && !(labAuto.defaultResults && p.defaultResult && vals[p.id] === p.defaultResult && !savedValues[s.id]?.[p.id]));
  }
  function missingParams(s) {
    const vals = valuesOf(s);
    return requiredParamsFor(s).filter((p) => (vals[p.id] || '').toString().trim() === '');
  }
  // Each checked test is judged on its own: a ready one gets verified even
  // when another checked test has nothing entered yet.
  const readySamples = checkedSamples.filter(isComplete);
  const incompleteSamples = checkedSamples.filter((s) => !isComplete(s));
  const allCheckedReady = checkedSamples.length > 0 && incompleteSamples.length === 0;
  // Editing results that were already VERIFIED (opened via "Edit Results" on
  // a report pending/awaiting release) is a correction, not first-time entry -
  // saving re-verifies and re-releases it in one step instead of requiring a
  // separate trip through Verify and then the main screen's Release action.
  const allCheckedWereVerified = checkedSamples.length > 0 && checkedSamples.every((s) => s.status === 'VERIFIED');

  async function handleSubmit() {
    if (busy || checkedSamples.length === 0) return;
    const badDiff = checkedSamples.map((s) => [s, diffOf(s)]).filter(([, d]) => d && d.entered > 0 && d.total !== 100);
    if (badDiff.length) {
      setError(badDiff.map(([s, d]) => `${testNameOf(s)}: differential count total is ${d.total}% - it must be 100%`).join(' · '));
      return;
    }
    // Mandatory Result Verification (Chief Admin): a test is saved only when
    // something changed - saving makes you its "entered by", and only another
    // user may then verify it. Unchanged tests entered by someone else are
    // just verified (or, already verified, released).
    const strict = !!labAuto.requireVerification;
    const toSave = strict ? checkedSamples.filter((s) => hasChanges(s) || !['RESULT_ENTERED', 'VERIFIED'].includes(s.status)) : checkedSamples;
    if (labAuto.sameResultWarning) {
      const repeats = toSave.flatMap((s) => {
        const vals = valuesOf(s);
        return requiredParamsFor(s)
          .filter((p) => !isCalc(p) && vals[p.id] !== savedValues[s.id]?.[p.id] && sameAsPrevious(vals[p.id], previous[p.id]))
          .map((p) => `${testNameOf(s)} - ${p.parameterName}: ${vals[p.id]} (previous ${formatShortDate(previous[p.id].date)})`);
      });
      if (repeats.length && !window.confirm(`These results exactly match this patient's previous result:\n\n${repeats.join('\n')}\n\nPlease re-check them against the analyzer / worksheet. Save anyway?`)) return;
    }
    setBusy(true);
    setError('');
    try {
      // Every checked sample's call runs in parallel instead of one-by-one -
      // with several tests checked, awaiting each sample's save/verify/release
      // in sequence could take several seconds and look stuck with no
      // feedback. The stage label below keeps the button honest about what's
      // still happening while it works.
      setStage('saving');
      await Promise.all(toSave.map((s) => {
        const params = paramsFor(s);
        const vals = valuesOf(s);
        const results = params.map((p) => ({ parameterId: p.id, value: (vals[p.id] || '').toString() }));
        const remark = remarks[s.id] || { text: '', big: false };
        return api.post(`/lab/samples/${s.id}/results`, { results, remarks: remark.text, remarksBig: remark.big });
      }));

      // Saving above moved every checked sample to RESULT_ENTERED - including
      // any that were already VERIFIED - so every complete one is verified
      // again here, or it would silently drop out of the release step.
      const failed = [];
      const notes = [];
      if (strict) {
        const saved = new Set(toSave.map((s) => s.id));
        const awaiting = readySamples.filter((s) => saved.has(s.id));
        const toVerify = readySamples.filter((s) => !saved.has(s.id) && s.status === 'RESULT_ENTERED');
        const toRelease = readySamples.filter((s) => !saved.has(s.id) && s.status === 'VERIFIED');
        if (toVerify.length) {
          setStage('verifying');
          await Promise.all(toVerify.map((s) => api.post(`/lab/samples/${s.id}/verify`)
            .catch((err) => { failed.push(`${testNameOf(s)}: ${err.response?.data?.message || 'could not verify'}`); })));
        }
        if (toRelease.length) {
          setStage('releasing');
          await Promise.all(toRelease.map((s) => api.post(`/lab/samples/${s.id}/release`)
            .catch((err) => { failed.push(`${testNameOf(s)}: ${err.response?.data?.message || 'could not release'}`); })));
        }
        if (awaiting.length) notes.push(`Saved - waiting for verification by another user (pathologist): ${awaiting.map(testNameOf).join(', ')}.`);
      } else if (readySamples.length > 0) {
        setStage('verifying');
        await Promise.all(readySamples.map((s) => api.post(`/lab/samples/${s.id}/verify`)
          .catch((err) => { failed.push(`${testNameOf(s)}: ${err.response?.data?.message || 'could not verify'}`); })));
        if (allCheckedReady && allCheckedWereVerified && failed.length === 0) {
          setStage('releasing');
          await Promise.all(readySamples.map((s) => api.post(`/lab/samples/${s.id}/release`)
            .catch((err) => { failed.push(`${testNameOf(s)}: ${err.response?.data?.message || 'could not release'}`); })));
        }
      }

      // Tell the main screen what happened, so nothing is silently left behind.
      if (incompleteSamples.length > 0) {
        notes.push(`Saved but NOT verified - no result entered yet for: ${incompleteSamples.map(testNameOf).join(', ')}.`);
      }
      if (failed.length > 0) notes.push(failed.join(' · '));
      onSaved(notes.length ? { notice: notes.join(' ') } : undefined);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to save');
    } finally {
      setStage('');
      setBusy(false);
    }
  }

  function hasChanges(sample) {
    if ((remarks[sample.id]?.text || '') !== (savedRemarks[sample.id] || '')) return true;
    const vals = valuesOf(sample);
    return paramsFor(sample).some(
      (p) => (vals[p.id] || '') !== (savedValues[sample.id]?.[p.id] || ''),
    );
  }

  return (
    <div className="review-screen">
      <div className="review-header">
        <strong>Review Results</strong>
        <span className="dot">•</span>
        <span className="meta">#{`LAB${String(group.billId).padStart(5, '0')}`}</span>
        <span className="dot">•</span>
        <span className="meta">{group.billNo}</span>
        <span className="dot">•</span>
        <span className="meta">{group.patient?.name}</span>
        {(group.patient?.age || group.patient?.gender) && (
          <>
            <span className="dot">•</span>
            <span className="meta">
              {formatAge(group.patient?.age, group.patient?.ageUnit)}
              {group.patient?.age && group.patient?.gender ? ' / ' : ''}
              {group.patient?.gender}
            </span>
          </>
        )}
        <button className="close-btn" onClick={onClose} aria-label="Close">×</button>
      </div>
      {labAuto.demoMode && (
        <div className="review-demo-banner">
          <span>DEMO / TRAINING CLIENT - values are random and reports print "DEMO - NOT A PATIENT REPORT"</span>
          <button type="button" onClick={() => autoPopulateDemo()} disabled={!!demoBusy || checkedSamples.length === 0}>
            {demoBusy === 'all' ? 'Filling…' : `Auto Populate All Ticked Tests (${checkedSamples.length})`}
          </button>
        </div>
      )}

      <div className="review-body">
        <div className="review-sidebar">
          <div className="review-select-all" onClick={toggleSelectAll} style={{ cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={checked.size === eligibleSamples.length && eligibleSamples.length > 0}
              ref={(el) => { if (el) el.indeterminate = checked.size > 0 && checked.size < eligibleSamples.length; }}
              onChange={toggleSelectAll}
              onClick={(e) => e.stopPropagation()}
            />
            <span>Select All</span>
            <span className="count">{checked.size}/{eligibleSamples.length}</span>
          </div>

          {eligibleSamples.map((s) => {
            const c = enteredCount(s);
            const complete = c.filled === c.total;
            const isChecked = checked.has(s.id);
            return (
              <div
                key={s.id}
                className={`review-test-row${isChecked ? ' active' : ''}`}
                onClick={() => toggleChecked(s.id)}
              >
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={() => toggleChecked(s.id)}
                  onClick={(e) => e.stopPropagation()}
                  style={{ marginTop: 2 }}
                />
                <div>
                  <div className="name">{s.BillItem?.TestMaster?.testName}</div>
                  <span className={`count-pill${complete ? ' complete' : ''}`}>{c.filled} / {c.total}</span>
                </div>
              </div>
            );
          })}
        </div>

        <div className="review-main">
          {error && <p className="error-text">{error}</p>}

          {checkedSamples.length === 0 && (
            <p className="masters-empty">Check a test on the left to enter or review its results.</p>
          )}

          {checkedSamples.some((s) => paramsFor(s).some((p) => !p.isInterpretation)) && (
            <div className="result-head-wrap">
              <table className="result-table">
                <ResultCols />
                <thead>
                  <tr><th>Parameter</th><th>Result</th><th>Normal range</th><th>Previous</th><th>Delta</th></tr>
                </thead>
              </table>
            </div>
          )}

          {checkedSamples.map((sample) => {
            const count = enteredCount(sample);
            const vals = valuesOf(sample);
            const diff = diffOf(sample);
            return (
              <div key={sample.id} className="review-section">
                <div className="review-main-header">
                  <h2>{sample.BillItem?.TestMaster?.testName}</h2>
                  {labAuto.demoMode && (
                    <button type="button" className="secondary" style={{ padding: '3px 10px', fontSize: 12 }} onClick={() => autoPopulateDemo([sample], sample.id)} disabled={!!demoBusy} title="Demo client: fill this test's empty parameters">
                      {demoBusy === sample.id ? 'Filling…' : 'Auto Populate'}
                    </button>
                  )}
                  {hasChanges(sample) && <span className="review-badge delta" title="Values changed since last save">Edited</span>}
                  <span className={`review-badge entered${count.filled === count.total ? '' : ' partial'}`}>
                    {count.filled} / {count.total} Entered
                  </span>
                  {diff && diff.entered > 0 && (
                    <span
                      className={`review-badge ${diff.total === 100 ? 'entered' : 'missing'}`}
                      title="Differential count - the % values must add up to 100"
                    >
                      Differential total: {diff.total}%{diff.total === 100 ? ' ✓' : ' (must be 100%)'}
                    </span>
                  )}
                  {count.filled === 0 && count.total > 0 && (
                    <span className="review-badge missing" title="Enter at least one result to verify and release this test">
                      No result entered yet
                    </span>
                  )}
                  {count.filled > 0 && count.filled < count.total && (
                    <span className="review-badge skipped" title="Optional - parameters left empty are simply not printed on the report">
                      Not entered (won&apos;t print): {missingParams(sample).map((p) => p.parameterName).join(', ')}
                    </span>
                  )}
                </div>

                {paramsFor(sample).some((p) => !p.isInterpretation) && (
                  <table className="result-table">
                    <ResultCols />
                    <tbody>
                      {paramsFor(sample).filter((p) => !p.isInterpretation).map((p) => {
                        const value = vals[p.id] || '';
                        const calc = isCalc(p);
                        const fromDefault = labAuto.defaultResults && p.defaultResult && value === p.defaultResult && !savedValues[sample.id]?.[p.id];
                        // Abnormal Flags / Reference Range Display: Chief Admin switches (on unless switched off).
                        const flag = labAuto.abnormalFlags === false ? null : resultFlag(value, p, !!labAuto.criticalFlags);
                        const showRange = labAuto.showRefRange !== false;
                        const prev = previous[p.id];
                        const delta = deltaOf(value, prev?.value);
                        const repeated = labAuto.sameResultWarning && !calc && value !== savedValues[sample.id]?.[p.id] && sameAsPrevious(value, prev);
                        const hasRange = p.normalRangeLow != null && p.normalRangeLow !== '' && p.normalRangeHigh != null && p.normalRangeHigh !== '';
                        return (
                          <tr key={p.id} className={flag ? `abnormal-row${flag.startsWith('C') ? ' critical-row' : ''}` : ''}>
                            <td className="rt-param">
                              {p.parameterCode && <span className="rt-code">{p.parameterCode}</span>}
                              {p.parameterName}
                              {labAuto.diffCountCheck && p.isDifferential && <span className="rt-tag diff" title="Part of the differential count (total 100%)">DC</span>}
                            </td>
                            <td className="rt-result">
                              <div className="rt-input">
                                {p.suggestions?.length > 0 && !calc ? (
                                  <SuggestionSelect
                                    className={flag ? 'abnormal' : ''}
                                    value={value}
                                    suggestions={p.suggestions}
                                    onChange={(v) => setValue(sample.id, p.id, v)}
                                    label={`${p.parameterName} result`}
                                  />
                                ) : (
                                  <input
                                    className={`${flag ? 'abnormal' : ''}${calc ? ' rt-calc' : ''}`}
                                    value={value}
                                    readOnly={calc}
                                    tabIndex={calc ? -1 : undefined}
                                    title={calc ? 'Calculated automatically from the other values' : undefined}
                                    onChange={(e) => setValue(sample.id, p.id, e.target.value)}
                                    aria-label={`${p.parameterName} result`}
                                  />
                                )}
                                <span className="rt-unit">{p.unit}</span>
                                {calc && <span className="rt-tag calc" title="Calculated automatically">Auto</span>}
                                {fromDefault && <span className="rt-tag default" title="Default result from the master - check it or change it">Default</span>}
                                {flag && <span className={`rt-flag ${flag}`} title={FLAG_LABEL[flag][1]}>{FLAG_LABEL[flag][0]}</span>}
                                {repeated && <span className="rt-tag same" title="Exactly the same as this patient's previous result - re-check it">Same as previous</span>}
                              </div>
                            </td>
                            <td className="rt-range" data-label="Normal">{!showRange ? <span className="rt-none">—</span> : p.normalRangeText?.trim() ? <span style={{ whiteSpace: 'pre-wrap' }}>{p.normalRangeText}</span> : (hasRange ? `${p.normalRangeLow} – ${p.normalRangeHigh}` : '—')}{showRange && !p.normalRangeText?.trim() && hasRange && p.unit ? <span className="rt-unit"> {p.unit}</span> : null}</td>
                            <td className="rt-prev" data-label="Previous">
                              {prev ? (
                                <>
                                  <span className={prev.isAbnormal ? 'prev-abnormal' : ''}>{prev.value}</span>
                                  <span className="rt-date" title={prev.billNo}>{formatShortDate(prev.date)}</span>
                                  {/* Every earlier visit, oldest first - shown for every parameter
                                      (the report's Trend tick box only affects the printed report). */}
                                  {prev.history?.length > 1 && (
                                    <span
                                      className="rt-trend"
                                      title={prev.history.map((h) => `${formatShortDate(h.date)}: ${h.value}${h.billNo ? ` (${h.billNo})` : ''}`).join('\n')}
                                    >
                                      <Sparkline points={prev.history} width={64} height={18} />
                                      <small>{prev.history.length} visits</small>
                                    </span>
                                  )}
                                </>
                              ) : <span className="rt-none">—</span>}
                            </td>
                            <td className="rt-delta" data-label="Delta">
                              {delta ? (
                                <span className={`delta-pill ${delta.diff > 0 ? 'up' : delta.diff < 0 ? 'down' : 'same'}`}>
                                  {delta.diff > 0 ? '▲' : delta.diff < 0 ? '▼' : '='} {formatNumber(Math.abs(delta.diff))}
                                  {delta.pct != null && delta.diff !== 0 && <small> ({delta.pct > 0 ? '+' : '−'}{Math.abs(delta.pct).toFixed(0)}%)</small>}
                                </span>
                              ) : <span className="rt-none">—</span>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}

                {paramsFor(sample).filter((p) => p.isInterpretation).map((p) => (
                  <div className="review-interpretation-card" key={p.id}>
                    <div className="p-name">{p.parameterCode ? `[${p.parameterCode}] ` : ''}{p.parameterName}</div>
                    {p.suggestions?.length > 0 && (
                      // Adds the picked text to the box, where it can still be edited.
                      <select
                        value=""
                        aria-label={`${p.parameterName} suggestions`}
                        onChange={(e) => {
                          const text = (values[sample.id]?.[p.id] || '').trimEnd();
                          setValue(sample.id, p.id, text ? `${text}\n${e.target.value}` : e.target.value);
                        }}
                      >
                        <option value="">Select a suggestion to add…</option>
                        {p.suggestions.map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                    )}
                    <textarea
                      rows={3}
                      value={values[sample.id]?.[p.id] || ''}
                      onChange={(e) => setValue(sample.id, p.id, e.target.value)}
                      placeholder="Enter interpretation / findings…"
                    />
                  </div>
                ))}

                <div className={`remarks-box${remarks[sample.id]?.big ? ' big' : ''}`}>
                  <div className="remarks-box-head">
                    <span className="remarks-label">Remarks <small>(optional · printed on the report)</small></span>
                    <div className="remarks-size" role="group" aria-label="Remarks box size">
                      <button
                        type="button"
                        className={!remarks[sample.id]?.big ? 'on' : ''}
                        onClick={() => setRemarkBig(sample.id, false)}
                        // A one-line box would silently drop line breaks (and break a table).
                        disabled={(remarks[sample.id]?.text || '').includes('\n')}
                        title={(remarks[sample.id]?.text || '').includes('\n') ? 'Remarks have several lines - keep the Big box' : 'One-line box'}
                      >
                        Small
                      </button>
                      <button type="button" className={remarks[sample.id]?.big ? 'on' : ''} onClick={() => setRemarkBig(sample.id, true)}>Big</button>
                    </div>
                  </div>
                  {remarks[sample.id]?.big ? (
                    <>
                      <textarea
                        rows={5}
                        value={remarks[sample.id]?.text || ''}
                        onChange={(e) => setRemarkText(sample.id, e.target.value)}
                        placeholder={'Interpretation / comments…\nFor a table, paste it from Excel, or type columns separated by |  e.g.\nAntibiotic | Result\nAmikacin | Sensitive'}
                      />
                      {parseRemarksTable(remarks[sample.id]?.text) && (
                        <div className="remarks-preview">
                          <span className="remarks-preview-label">Table preview (as on report)</span>
                          <RemarksContent text={remarks[sample.id].text} />
                        </div>
                      )}
                    </>
                  ) : (
                    <input
                      value={remarks[sample.id]?.text || ''}
                      onChange={(e) => setRemarkText(sample.id, e.target.value)}
                      placeholder="e.g. Sample slightly haemolysed - repeat advised"
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="review-footer">
        <span className="checked-count">{checkedSamples.length} of {eligibleSamples.length} test(s) checked</span>
        <button onClick={handleSubmit} disabled={busy || checkedSamples.length === 0}>
          {busy
            ? { saving: 'Saving…', verifying: 'Verifying…', releasing: 'Releasing…' }[stage] || 'Saving…'
            : labAuto.requireVerification
              ? `Save / Verify ${checkedSamples.length} Test${checkedSamples.length === 1 ? '' : 's'}`
            : allCheckedReady
              ? (allCheckedWereVerified
                ? `Release ${checkedSamples.length} Test${checkedSamples.length === 1 ? '' : 's'}`
                : `Mark Reviewed ${checkedSamples.length} Test${checkedSamples.length === 1 ? '' : 's'}`)
              : readySamples.length > 0
                ? `Save & Verify ${readySamples.length} of ${checkedSamples.length}`
                : `Save Results (${checkedSamples.length})`}
        </button>
      </div>
    </div>
  );
}
