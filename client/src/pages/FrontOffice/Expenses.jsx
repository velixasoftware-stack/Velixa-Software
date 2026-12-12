import { useEffect, useState } from 'react';
import api from '../../api/client';
import { downloadFile } from '../../utils/download';
import { Icon } from '../../components/Icons';
import { formatDateDMY } from '../../utils/format';

/** ₹ with Indian digit grouping, e.g. ₹1,05,000. */
function inr(n) {
  return `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function monthStart(today) {
  return `${today.slice(0, 8)}01`;
}

function blankForm(meta) {
  const me = meta?.users?.find((u) => u.username === meta.me);
  return {
    expenseDate: meta?.today || '',
    category: '',
    amount: '',
    paymentMode: 'Cash',
    paidTo: '',
    description: '',
    takenFromUserId: me ? String(me.id) : '',
  };
}

/**
 * Expenses: money a clinic pays out (rent, salary, courier...). Each one
 * records which user's collection the amount was taken from - it comes off
 * that user (and its payment mode) in the Reports' User-wise / Payment
 * Mode-wise tables and the Net in Hand totals. Day-wise or month-wise
 * summary, by category and by user, with an Excel download.
 */
export default function Expenses() {
  const [meta, setMeta] = useState(null);
  const [form, setForm] = useState(blankForm(null));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [groupBy, setGroupBy] = useState('day');
  const [list, setList] = useState([]);
  const [report, setReport] = useState(null);
  const [showCancelled, setShowCancelled] = useState(false);
  const [cancelling, setCancelling] = useState(null); // expense being cancelled
  const [cancelReason, setCancelReason] = useState('');

  useEffect(() => {
    api.get('/expenses/meta').then(({ data }) => {
      setMeta(data);
      if (data.enabled) {
        setForm(blankForm(data));
        setFromDate(monthStart(data.today));
        setToDate(data.today);
      }
    }).catch(() => setMeta({ enabled: false, message: 'Failed to load Expenses' }));
  }, []);

  const params = { from: fromDate || undefined, to: toDate || undefined };

  function load() {
    if (!meta?.enabled) return;
    api.get('/expenses', { params }).then((r) => setList(r.data)).catch(() => setList([]));
    api.get('/expenses/report', { params: { ...params, groupBy } }).then((r) => setReport(r.data)).catch(() => setReport(null));
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [meta, fromDate, toDate, groupBy]);

  async function save(e) {
    e.preventDefault();
    setError(''); setMessage('');
    if (!form.category.trim()) return setError('Category is required.');
    if (!(Number(form.amount) > 0)) return setError('Enter an amount more than 0.');
    if (!form.takenFromUserId) return setError('Choose the user the amount was taken from.');
    setSaving(true);
    try {
      await api.post('/expenses', { ...form, amount: Number(form.amount) });
      const user = meta.users.find((u) => String(u.id) === form.takenFromUserId);
      setMessage(`Saved: ${inr(form.amount)} for ${form.category.trim()}, taken from ${user?.name || user?.username}.`);
      setForm({ ...blankForm(meta), takenFromUserId: form.takenFromUserId, expenseDate: form.expenseDate });
      load();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to save expense');
    } finally {
      setSaving(false);
    }
  }

  async function confirmCancel(e) {
    e.preventDefault();
    if (!cancelReason.trim()) return;
    try {
      await api.put(`/expenses/${cancelling.id}/cancel`, { reason: cancelReason.trim() });
      setCancelling(null); setCancelReason('');
      load();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to cancel expense');
      setCancelling(null);
    }
  }

  function excel() {
    const p = new URLSearchParams({ format: 'xlsx', groupBy });
    if (fromDate) p.set('from', fromDate);
    if (toDate) p.set('to', toDate);
    downloadFile(`/expenses/report?${p.toString()}`, 'expenses.xlsx');
  }

  if (!meta) return <div className="card">Loading…</div>;
  if (!meta.enabled) {
    return (
      <div className="card">
        <h3>Expenses</h3>
        <p style={{ color: '#64748b' }}>{meta.message || 'Expenses are not enabled for this clinic.'}</p>
      </div>
    );
  }

  const shown = showCancelled ? list : list.filter((x) => !x.cancelledAt);
  const periodLabel = groupBy === 'month' ? 'Month' : 'Date';

  return (
    <div>
      <div className="card">
        <h3 className="step-heading">Add Expense <span className="step-hint">— the amount comes off the chosen user's collection in Reports</span></h3>
        <form onSubmit={save}>
          <div className="form-grid">
            <label><span>Date *</span>
              <input type="date" value={form.expenseDate} max={meta.today} onChange={(e) => setForm((f) => ({ ...f, expenseDate: e.target.value }))} required />
            </label>
            <label><span>Category *</span>
              <input
                list="expense-categories"
                value={form.category}
                onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
                placeholder="Pick or type, e.g. Rent"
                maxLength={100}
                required
              />
              <datalist id="expense-categories">
                {meta.categories.map((c) => <option key={c} value={c} />)}
              </datalist>
            </label>
            <label><span>Amount (₹) *</span>
              <input type="number" min="0.01" step="0.01" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} required />
            </label>
            <label><span>Payment Mode</span>
              <select value={form.paymentMode} onChange={(e) => setForm((f) => ({ ...f, paymentMode: e.target.value }))}>
                {meta.paymentModes.map((m) => <option key={m}>{m}</option>)}
              </select>
            </label>
            <label><span>Amount Taken From (User) *</span>
              <select value={form.takenFromUserId} onChange={(e) => setForm((f) => ({ ...f, takenFromUserId: e.target.value }))} required>
                <option value="">Select user…</option>
                {meta.users.map((u) => (
                  <option key={u.id} value={u.id}>{u.name && u.name !== u.username ? `${u.name} (${u.username})` : u.username}</option>
                ))}
              </select>
            </label>
            <label><span>Paid To</span>
              <input value={form.paidTo} onChange={(e) => setForm((f) => ({ ...f, paidTo: e.target.value }))} placeholder="Person / shop (optional)" maxLength={150} />
            </label>
            <label style={{ gridColumn: 'span 2' }}><span>Description</span>
              <input value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="Optional note" maxLength={500} />
            </label>
          </div>
          {error && <p className="error-text">{error}</p>}
          {message && <p style={{ color: '#166534' }}>{message}</p>}
          <button type="submit" disabled={saving} style={{ marginTop: 8 }}>{saving ? 'Saving…' : 'Save Expense'}</button>
        </form>
      </div>

      <div className="dash-bar no-print">
        <div className="dash-bar-title">
          <span className="dash-bar-icon"><Icon name="wallet" size={16} /></span>
          <div>
            <strong>Expense Report</strong>
            <span>{fromDate || toDate ? `${fromDate || '…'} → ${toDate || 'today'}` : 'All dates'}</span>
          </div>
        </div>
        <div className="dash-bar-controls">
          <div className="df-field"><span>From</span>
            <input type="date" value={fromDate} max={toDate || undefined} onChange={(e) => setFromDate(e.target.value)} />
          </div>
          <div className="df-field"><span>To</span>
            <input type="date" value={toDate} min={fromDate || undefined} onChange={(e) => setToDate(e.target.value)} />
          </div>
          <div className="df-field"><span>View</span>
            <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
              <option value="day">Day-wise</option>
              <option value="month">Month-wise</option>
            </select>
          </div>
          <button type="button" className="dash-btn ghost" onClick={() => { setFromDate(meta.today); setToDate(meta.today); }}>Today</button>
          <button type="button" className="dash-btn ghost" onClick={() => { setFromDate(monthStart(meta.today)); setToDate(meta.today); }}>This Month</button>
          <button type="button" className="dash-btn excel" onClick={excel}>⬇ Excel</button>
          <button type="button" className="dash-btn pdf" onClick={() => window.print()}><Icon name="print" size={13} /> Print / PDF</button>
        </div>
      </div>

      <div className="kpi-row">
        <div className="kpi kpi-rose"><span className="kpi-icon"><Icon name="wallet" size={16} /></span><div className="kpi-body"><div className="kpi-value">{inr(report?.total)}</div><div className="kpi-label">Total Expenses</div></div></div>
        <div className="kpi kpi-indigo"><span className="kpi-icon"><Icon name="orders" size={16} /></span><div className="kpi-body"><div className="kpi-value">{report?.count ?? 0}</div><div className="kpi-label">Entries</div>{report?.cancelledCount > 0 && <div className="kpi-hint">{report.cancelledCount} cancelled (not counted)</div>}</div></div>
      </div>

      <div className="report-split">
        <div className="card">
          <h3>{groupBy === 'month' ? 'Month-wise' : 'Day-wise'}</h3>
          <table>
            <thead><tr><th>{periodLabel}</th><th>Entries</th><th>Amount</th></tr></thead>
            <tbody>
              {(report?.byPeriod || []).map((p) => (
                <tr key={p.period}><td>{groupBy === 'month' ? p.period : formatDateDMY(new Date(`${p.period}T00:00:00`))}</td><td>{p.count}</td><td><strong>{inr(p.amount)}</strong></td></tr>
              ))}
              {!report?.byPeriod?.length && <tr><td colSpan={3}>No expenses in this period.</td></tr>}
            </tbody>
            {report?.byPeriod?.length > 1 && (
              <tfoot><tr><th>Total</th><th>{report.count}</th><th>{inr(report.total)}</th></tr></tfoot>
            )}
          </table>
        </div>
        <div className="card">
          <h3>Category-wise</h3>
          <table>
            <thead><tr><th>Category</th><th>Entries</th><th>Amount</th></tr></thead>
            <tbody>
              {(report?.byCategory || []).map((c) => <tr key={c.category}><td>{c.category}</td><td>{c.count}</td><td>{inr(c.amount)}</td></tr>)}
              {!report?.byCategory?.length && <tr><td colSpan={3}>—</td></tr>}
            </tbody>
          </table>
          <h3 style={{ marginTop: 16 }}>User-wise (taken from)</h3>
          <table>
            <thead><tr><th>User</th><th>Entries</th><th>Amount</th></tr></thead>
            <tbody>
              {(report?.byUser || []).map((u) => <tr key={u.user}><td>{u.name !== u.user ? `${u.name} (${u.user})` : u.user}</td><td>{u.count}</td><td>{inr(u.amount)}</td></tr>)}
              {!report?.byUser?.length && <tr><td colSpan={3}>—</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <div className="topbar">
          <h3 style={{ margin: 0 }}>All Expenses</h3>
          <label className="no-print" style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0, fontWeight: 'normal' }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} />
            Show cancelled
          </label>
        </div>
        <table>
          <thead>
            <tr><th>Date</th><th>Category</th><th>Amount</th><th>Mode</th><th>Taken From</th><th>Paid To</th><th>Description</th><th>Entered By</th><th className="no-print" /></tr>
          </thead>
          <tbody>
            {shown.map((x) => (
              <tr key={x.id} style={x.cancelledAt ? { color: '#94a3b8' } : undefined}>
                <td>{formatDateDMY(new Date(`${x.expenseDate}T00:00:00`))}</td>
                <td style={x.cancelledAt ? { textDecoration: 'line-through' } : undefined}>{x.category}</td>
                <td style={x.cancelledAt ? { textDecoration: 'line-through' } : undefined}><strong>{inr(x.amount)}</strong></td>
                <td>{x.paymentMode}</td>
                <td>{x.takenFromName}</td>
                <td>{x.paidTo || '—'}</td>
                <td>{x.description || '—'}{x.cancelledAt && <div className="cell-sub">Cancelled by {x.cancelledBy}: {x.cancelReason}</div>}</td>
                <td>{x.createdBy}{x.location && <div className="cell-sub">{x.location}</div>}</td>
                <td className="no-print">
                  {!x.cancelledAt && (
                    <button type="button" className="secondary" style={{ padding: '3px 10px', fontSize: 12 }} onClick={() => { setCancelling(x); setCancelReason(''); }}>
                      Cancel
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {shown.length === 0 && <tr><td colSpan={9}>No expenses in this period.</td></tr>}
          </tbody>
        </table>
      </div>

      {cancelling && (
        <div className="modal-overlay" onClick={() => setCancelling(null)}>
          <form className="modal-card" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()} onSubmit={confirmCancel}>
            <h2>Cancel Expense</h2>
            <p style={{ fontSize: 13, color: '#475569' }}>
              {inr(cancelling.amount)} · {cancelling.category} · taken from {cancelling.takenFromName}. A cancelled
              expense stays in the list but is no longer counted in any total.
            </p>
            <label><span>Reason *</span>
              <input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} autoFocus required maxLength={255} />
            </label>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
              <button type="button" className="secondary" onClick={() => setCancelling(null)}>Back</button>
              <button type="submit" disabled={!cancelReason.trim()}>Cancel Expense</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
