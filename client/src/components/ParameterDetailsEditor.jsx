import { useEffect, useState } from 'react';
import api from '../api/client';
import { SuggestionSettings } from './ResultSuggestions';
import { formulaError } from '../utils/formula';

// {12} -> [Hemoglobin] so a formula reads in parameter names.
function readableFormula(formula, params) {
  const names = new Map(params.map((p) => [p.id, p.parameterName]));
  return (formula || '').replace(/\{(\d+)\}/g, (m, id) => `[${names.get(Number(id)) || `parameter ${id}`}]`);
}

/**
 * Default result, formula (calculated parameter) and differential count flag
 * of a parameter. Used at result entry only by clients Chief Admin switched
 * the matching setting on for. A clinic sees a universal parameter's as
 * read-only - they belong to Chief Admin's master.
 */
function ResultEntrySettings({ apiBase, param, testParams, readOnly, onSaved }) {
  const blank = () => ({
    defaultResult: param.defaultResult || '', formula: param.formula || '',
    formulaDecimals: param.formulaDecimals ?? '', isDifferential: !!param.isDifferential,
    criticalLow: param.criticalLow ?? '', criticalHigh: param.criticalHigh ?? '',
  });
  const [form, setForm] = useState(blank);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { setForm(blank()); setMessage(''); setError(''); }, [param.id, param.defaultResult, param.formula, param.formulaDecimals, param.isDifferential, param.criticalLow, param.criticalHigh]); // eslint-disable-line react-hooks/exhaustive-deps

  const others = testParams.filter((p) => p.id !== param.id && !p.isInterpretation);
  const problem = form.formula.trim() ? formulaError(form.formula) : null;
  const changed = form.defaultResult.trim() !== (param.defaultResult || '') || form.formula.trim() !== (param.formula || '')
    || String(form.formulaDecimals) !== String(param.formulaDecimals ?? '') || form.isDifferential !== !!param.isDifferential
    || String(form.criticalLow).trim() !== String(param.criticalLow ?? '') || String(form.criticalHigh).trim() !== String(param.criticalHigh ?? '');

  function insert(text) {
    setForm((f) => ({ ...f, formula: `${f.formula}${f.formula && !/[\s(]$/.test(f.formula) ? ' ' : ''}${text}` }));
  }

  async function save(e) {
    e.preventDefault();
    if (problem) { setError(`Formula: ${problem}`); return; }
    if (param.clientId == null && !window.confirm(`Save result entry settings of "${param.parameterName}" for ALL clients?`)) return;
    setSaving(true); setError(''); setMessage('');
    try {
      const { data } = await api.put(`${apiBase}/parameters/${param.id}`, {
        defaultResult: form.defaultResult, formula: form.formula, formulaDecimals: form.formulaDecimals, isDifferential: form.isDifferential,
        criticalLow: String(form.criticalLow).trim(), criticalHigh: String(form.criticalHigh).trim(),
      });
      setMessage(data.message || 'Saved');
      await onSaved();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save');
    } finally {
      setSaving(false);
    }
  }

  if (readOnly) {
    if (!param.defaultResult && !param.formula && !param.isDifferential && param.criticalLow == null && param.criticalHigh == null) return null;
    return (
      <div style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: 12, margin: '0 0 14px', fontSize: 13 }}>
        <h4 style={{ margin: '0 0 4px' }}>Result Entry Settings <small style={{ color: '#64748b', fontWeight: 400 }}>(set by Chief Admin)</small></h4>
        {param.defaultResult && <div>Default result: <strong>{param.defaultResult}</strong></div>}
        {param.formula && <div>Formula: <strong>{readableFormula(param.formula, testParams)}</strong></div>}
        {param.isDifferential && <div>Part of the differential count (total 100%)</div>}
        {(param.criticalLow != null || param.criticalHigh != null) && <div>Critical limits: <strong>{param.criticalLow ?? '—'} / {param.criticalHigh ?? '—'}</strong></div>}
      </div>
    );
  }

  return (
    <form onSubmit={save} style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: 12, margin: '0 0 14px' }}>
      <h4 style={{ margin: '0 0 4px' }}>Result Entry Settings</h4>
      <p style={{ fontSize: 12, color: '#64748b', margin: '0 0 8px' }}>
        Used only for clients with the matching option enabled (Chief Admin &gt; Client).
      </p>
      {param.isInterpretation || !others.length ? null : (
        <>
          <label><span>Formula (calculated parameter - leave empty for a typed-in value)</span>
            <input value={form.formula} onChange={(e) => setForm((f) => ({ ...f, formula: e.target.value }))} placeholder="Click parameters below, then type * / + - ( ) and numbers" />
          </label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, margin: '4px 0' }}>
            {others.map((p) => (
              <button type="button" key={p.id} className="secondary" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => insert(`{${p.id}}`)}>
                {p.parameterName}
              </button>
            ))}
            <button type="button" className="secondary" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => insert('AGE')} title="Patient age in years">Age</button>
          </div>
          {form.formula.trim() && (
            <p style={{ fontSize: 12, margin: '0 0 6px', color: problem ? '#b91c1c' : '#166534' }}>
              {problem ? `Formula: ${problem}` : `= ${readableFormula(form.formula, testParams)}`}
            </p>
          )}
          <label style={{ maxWidth: 160 }}><span>Decimals</span>
            <input type="number" min="0" max="4" value={form.formulaDecimals} onChange={(e) => setForm((f) => ({ ...f, formulaDecimals: e.target.value }))} placeholder="2" />
          </label>
        </>
      )}
      <label><span>Default Result (text only, e.g. Pale yellow, Negative, Non-reactive)</span>
        <input value={form.defaultResult} onChange={(e) => setForm((f) => ({ ...f, defaultResult: e.target.value }))} placeholder="Leave empty for none" />
      </label>
      {!param.isInterpretation && (
        <div className="form-grid" style={{ marginTop: 6 }}>
          <label><span>Critical Low (flag Critical below)</span>
            <input value={form.criticalLow} onChange={(e) => setForm((f) => ({ ...f, criticalLow: e.target.value }))} placeholder="e.g. 7" inputMode="decimal" />
          </label>
          <label><span>Critical High (flag Critical above)</span>
            <input value={form.criticalHigh} onChange={(e) => setForm((f) => ({ ...f, criticalHigh: e.target.value }))} placeholder="e.g. 20" inputMode="decimal" />
          </label>
        </div>
      )}
      {!param.isInterpretation && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
          <input type="checkbox" style={{ width: 16, height: 16 }} checked={form.isDifferential} onChange={(e) => setForm((f) => ({ ...f, isDifferential: e.target.checked }))} />
          <span>Part of the differential count (e.g. CBP Neutrophils / Lymphocytes / Monocytes / Eosinophils / Basophils %) - all must total 100%</span>
        </label>
      )}
      <button type="submit" disabled={saving || !changed || !!problem} style={{ marginTop: 8 }}>{saving ? 'Saving…' : 'Save Result Entry Settings'}</button>
      {message && <p style={{ color: '#166534', fontSize: 13, margin: '6px 0 0' }}>{message}</p>}
      {error && <p className="error-text" style={{ margin: '6px 0 0' }}>{error}</p>}
    </form>
  );
}

/**
 * Name / unit / method of one parameter, editable after it was created.
 * apiBase: '/admin/masters' (Chief Admin) or '/test-config' (client).
 * - Chief Admin: changes the universal parameter for every client.
 * - Client, own parameter: changes it directly.
 * - Client, universal parameter: saved for this lab only (other labs and
 *   Chief Admin's master keep theirs); "Use Chief Admin's" undoes it.
 * onSaved: reload the screen's data (and the open parameter).
 */
export default function ParameterDetailsEditor({ apiBase, param, isClient, onSaved, testParams = [] }) {
  const [form, setForm] = useState({ parameterName: '', unit: '', method: '' });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setForm({ parameterName: param.parameterName || '', unit: param.unit || '', method: param.method || '' });
  }, [param.id, param.parameterName, param.unit, param.method]);

  const universal = param.clientId == null;
  const labOnly = isClient && universal;
  const master = param.masterLabel;
  const changed = form.parameterName.trim() !== (param.parameterName || '')
    || form.unit.trim() !== (param.unit || '')
    || form.method.trim() !== (param.method || '');

  async function save(body) {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const { data } = await api.put(`${apiBase}/parameters/${param.id}`, body);
      setMessage(data.message || 'Saved');
      await onSaved();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save the parameter');
    } finally {
      setSaving(false);
    }
  }

  function handleSave(e) {
    e.preventDefault();
    if (!form.parameterName.trim()) { setError('Parameter name is required'); return; }
    if (!isClient && universal && !window.confirm(`Change "${param.parameterName}" for ALL clients?\n\nLabs that set their own name/unit for it keep theirs.`)) return;
    save({ parameterName: form.parameterName, unit: form.unit, method: form.method });
  }

  return (
    <>
    <form onSubmit={handleSave} style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: 12, margin: '8px 0 14px' }}>
      <h4 style={{ margin: '0 0 4px' }}>Parameter Details</h4>
      <p style={{ fontSize: 12, color: '#64748b', margin: '0 0 8px' }}>
        {labOnly && 'Universal parameter - your changes apply to YOUR LAB ONLY (result entry and reports). Other labs keep Chief Admin\'s.'}
        {!isClient && universal && 'Universal parameter - changes apply to all clients.'}
        {isClient && !universal && 'Your own parameter.'}
      </p>
      <div className="form-grid" style={{ alignItems: 'end' }}>
        <label><span>Parameter Name</span>
          <input value={form.parameterName} onChange={(e) => setForm((f) => ({ ...f, parameterName: e.target.value }))} required />
        </label>
        <label><span>Unit</span>
          <input value={form.unit} onChange={(e) => setForm((f) => ({ ...f, unit: e.target.value }))} placeholder="e.g. g/dL" />
        </label>
        <label><span>Method</span>
          <input value={form.method} onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))} placeholder="e.g. Photometry" />
        </label>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="submit" disabled={saving || !changed}>{saving ? 'Saving…' : 'Save Details'}</button>
          {labOnly && param.labelCustomizedForClient && (
            <button type="button" className="secondary" disabled={saving} onClick={() => save({ reset: true })}>
              Use Chief Admin&apos;s
            </button>
          )}
        </div>
      </div>
      {labOnly && param.labelCustomizedForClient && master && (
        <p style={{ fontSize: 12, color: '#b45309', margin: '6px 0 0' }}>
          Chief Admin&apos;s: {master.parameterName} · {master.unit || 'no unit'} · {master.method || 'no method'}
        </p>
      )}
      {message && <p style={{ color: '#166534', fontSize: 13, margin: '6px 0 0' }}>{message}</p>}
      {error && <p className="error-text" style={{ margin: '6px 0 0' }}>{error}</p>}
    </form>
    {isClient && <SuggestionSettings param={param} onSaved={onSaved} />}
    <ResultEntrySettings apiBase={apiBase} param={param} testParams={testParams} readOnly={labOnly} onSaved={onSaved} />
    </>
  );
}
