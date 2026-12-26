import { useEffect, useState } from 'react';
import { api } from './api.js';
import { useCached } from './cache.js';
import { Route, Table } from './ui.jsx';

const REFUND = { pending: 'Refund waiting for approval', approved: 'Refund approved', rejected: 'Refund rejected' };
const TONE = { pending: 'wait', approved: 'ok', rejected: 'stop' };

export const Refund = ({ value }) => (value ? <span className={`tag ${TONE[value]}`}>{REFUND[value]}</span> : null);

// The customer's own orders, shared by every page that shows them.
export function useOrders() {
  const [orders, setOrders] = useCached('orders', null);
  const [error, setError] = useState('');
  const load = () => api('/api/orders').then((data) => setOrders(data.orders)).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);
  return { orders, error, load };
}

export function OrderTable({ orders }) {
  if (!orders) return <p className="empty-note">Loading</p>;
  return (
    <Table
      head={['Order', 'Item', 'Total', 'Progress', 'Refund']}
      empty="No orders yet. Place one from the store."
      rows={orders.map((o) => ({
        key: o.id,
        cells: [`#${o.id}`, o.item, `Rs ${o.total}`, <Route status={o.status} />, <Refund value={o.refund} />]
      }))}
    />
  );
}

export function OrderList({ orders }) {
  if (!orders) return <p className="muted small">Loading</p>;
  if (!orders.length) return <p className="muted small">No orders yet</p>;
  return orders.map((o) => (
    <p key={o.id} className="small order">
      #{o.id} {o.item}<br />
      <span className="muted">Rs {o.total} · {o.status}</span> <Refund value={o.refund} />
    </p>
  ));
}
