'use client';
import Link from 'next/link';
import { OrderTable, useOrders } from '../../lib/orders.jsx';
import { Card, Page } from '../../lib/ui.jsx';

export default function OrdersPage() {
  const { orders, error } = useOrders();
  return (
    <Page title="My orders" about="Ask the assistant about any order by its number." actions={<Link className="button primary" href="/chat">Ask the assistant</Link>}>
      {error && <p className="error">{error}</p>}
      <Card><OrderTable orders={orders} /></Card>
    </Page>
  );
}
