'use client';
import { useState } from 'react';
import { api } from '../../../lib/api.js';
import { DeskPage } from '../../../lib/desk.jsx';
import { SHOPS } from '../../../lib/shops.js';
import { Card, Status, Table } from '../../../lib/ui.jsx';

export default function AdminOrdersPage() {
  const [filter, setFilter] = useState('all');
  return (
    <DeskPage title="Orders" about="Move an order along and the customer sees it at once." needs={['orders']}>
      {({ orders }, run) => (
        <Card
          title={`${orders.length} orders`}
          action={(
            <select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value)}>
              {['all', 'processing', 'shipped', 'delivered', 'refunded'].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          )}
        >
          <Table
            head={['Order', 'Item', 'Customer', 'Store', 'Total', 'Status']}
            empty="No orders in this view"
            rows={orders.filter((o) => filter === 'all' || o.status === filter).map((o) => ({
              key: `${o.shop}-${o.id}`,
              cells: [`#${o.id}`, o.item, o.customer, SHOPS[o.shop], `Rs ${o.total}`, o.status === 'refunded' ? <Status value={o.status} /> : (
                <select
                  aria-label={`Status of order ${o.id} in ${SHOPS[o.shop]}`}
                  value={o.status}
                  onChange={(e) => run(() => api(`/api/admin/orders/${o.shop}/${o.id}/status`, { body: { status: e.target.value } }))}
                >
                  {['processing', 'shipped', 'delivered'].map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              )]
            }))}
          />
        </Card>
      )}
    </DeskPage>
  );
}
