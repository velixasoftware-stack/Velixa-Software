import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import api from '../../api/client';
import BillReceiptSheet from '../../components/BillReceiptSheet';
import ShareButton from '../../components/ShareButton';
import { isThermal, printThermalReceipt, ThermalPreview } from '../../components/ThermalReceipt';

export default function BillPrint() {
  const { billId } = useParams();
  const [bill, setBill] = useState(null);
  const [error, setError] = useState('');
  const [format, setFormat] = useState('A4');

  useEffect(() => {
    api.get(`/billing/bills/${billId}`)
      .then((r) => setBill(r.data))
      .catch((err) => setError(err.response?.data?.message || 'Failed to load bill'));
    api.get('/billing-settings').then((r) => setFormat(r.data.billPrintFormat || 'A4')).catch(() => {});
  }, [billId]);
  const thermal = isThermal(format);

  if (error) return <div className="card"><p className="error-text">{error}</p></div>;
  if (!bill) return <p>Loading…</p>;

  return (
    <div>
      <div className="no-print" style={{ marginBottom: 16, display: 'flex', gap: 8 }}>
        <Link to="/app/orders">&larr; Back to Orders</Link>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          <ShareButton apiPath={`/billing/bills/${billId}/share`} />
          <button onClick={() => (thermal ? printThermalReceipt(bill, format) : window.print())}>Print Bill</button>
        </div>
      </div>

      {thermal ? <ThermalPreview bill={bill} format={format} /> : <BillReceiptSheet bill={bill} />}
    </div>
  );
}
