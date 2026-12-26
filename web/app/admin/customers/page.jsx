'use client';
import { useState } from 'react';
import { api } from '../../../lib/api.js';
import { DeskPage } from '../../../lib/desk.jsx';
import { SHOPS } from '../../../lib/shops.js';
import { Card, Status, Table } from '../../../lib/ui.jsx';

export default function CustomersPage() {
  const [order, setOrder] = useState({ customer: '', item: '', total: '' });
  return (
    <DeskPage title="Customers" about="Block an account or add an order for a customer." needs={['customers']}>
      {({ customers }, run) => {
        const addOrder = (event) => {
          event.preventDefault();
          run(async () => {
            await api(`/api/customers/${order.customer}/orders`, { body: { item: order.item, total: Number(order.total) } });
            setOrder({ customer: '', item: '', total: '' });
          });
        };
        return (
          <>
            <Card>
              <Table
                head={['Name', 'Email', 'Store', 'Orders', 'Status', 'Action']}
                empty="No customers yet"
                rows={customers.map((c) => ({
                  key: c.id,
                  cells: [c.name, c.email, SHOPS[c.shop], c.orders, <Status value={c.active ? 'active' : 'blocked'} />, c.admin ? <span className="muted">Admin</span> : (
                    <button type="button" onClick={() => run(() => api(`/api/customers/${c.id}/status`, { body: { active: !c.active } }))}>
                      {c.active ? 'Block' : 'Unblock'}
                    </button>
                  )]
                }))}
              />
            </Card>
            <Card title="Add an order">
              <form className="row" onSubmit={addOrder}>
                <select aria-label="Customer" required value={order.customer} onChange={(e) => setOrder({ ...order, customer: e.target.value })}>
                  <option value="">Choose customer</option>
                  {customers.map((c) => <option key={c.id} value={c.id}>{c.name} ({SHOPS[c.shop]})</option>)}
                </select>
                <input aria-label="Item" required placeholder="Item" value={order.item} onChange={(e) => setOrder({ ...order, item: e.target.value })} />
                <input aria-label="Price" required type="number" min="1" placeholder="Price (Rs)" value={order.total} onChange={(e) => setOrder({ ...order, total: e.target.value })} />
                <button type="submit" className="primary">Add order</button>
              </form>
            </Card>
          </>
        );
      }}
    </DeskPage>
  );
}
