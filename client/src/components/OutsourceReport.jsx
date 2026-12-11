import { useState } from 'react';
import { Link } from 'react-router-dom';
import { patientLabel } from '../utils/format';
import { OUTSOURCE_STATUS, openOutsourceReport } from '../utils/outsourceReport';

const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

// The report screen for an order sent to an outside lab: that lab's uploaded
// report, printed as it is on its letterhead (no results entered here).
export default function OutsourceReport({ info }) {
  const [state, setState] = useState(info);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const status = OUTSOURCE_STATUS[state.status];

  async function handlePrint() {
    setBusy(true); setError('');
    try {
      await openOutsourceReport(state.billId);
      setState((s) => ({ ...s, status: 'COMPLETED', printedAt: s.printedAt || new Date().toISOString() }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card" style={{ maxWidth: 640 }}>
      <h3>Outside Lab Report - {state.billNo}</h3>
      {state.patient && <p><strong>{patientLabel(state.patient)}</strong>{state.patient.umr ? ` · ${state.patient.umr}` : ''}</p>}
      <table>
        <tbody>
          <tr><th style={{ textAlign: 'left' }}>Sent to</th><td>{state.labName || '—'}</td></tr>
          <tr><th style={{ textAlign: 'left' }}>Status</th><td>{status ? <span className={`badge ${status.badge}`}>{status.label}</span> : '—'}</td></tr>
          <tr><th style={{ textAlign: 'left' }}>Uploaded</th><td>{when(state.uploadedAt)}{state.uploadedBy ? ` by ${state.uploadedBy}` : ''}</td></tr>
          <tr><th style={{ textAlign: 'left' }}>Printed</th><td>{when(state.printedAt)}{state.printedBy ? ` by ${state.printedBy}` : ''}</td></tr>
        </tbody>
      </table>
      <p style={{ fontSize: 13, color: '#64748b' }}>
        The report prints exactly as the lab sent it, on {state.labName ? `${state.labName}'s` : 'the lab’s'} letterhead. It opens as a PDF
        in a new tab; print it from there. The first print marks the order Completed.
      </p>
      {error && <p className="error-text">{error}</p>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" onClick={handlePrint} disabled={busy}>{busy ? 'Opening…' : 'Print Report'}</button>
        <Link to="/app/orders"><button type="button" className="secondary">Back to Orders</button></Link>
      </div>
    </div>
  );
}
