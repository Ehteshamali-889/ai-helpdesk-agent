'use client';
import Link from 'next/link';
import { OrderTable, useOrders } from '../lib/orders.jsx';
import { useSession } from '../lib/session.jsx';
import { SHOPS } from '../lib/shops.js';
import { Card, Page, Stat } from '../lib/ui.jsx';

export default function HomePage() {
  const { user } = useSession();
  const { orders, error } = useOrders();
  const count = (test) => (orders ? orders.filter(test).length : '-');

  return (
    <Page
      title="Home"
      about={`${SHOPS[user.shop]} store`}
      actions={<><Link className="button" href="/store">Place an order</Link><Link className="button primary" href="/chat">Ask the assistant</Link></>}
    >
      {error && <p className="error">{error}</p>}
      <div className="stats">
        <Stat label="Orders" value={orders ? orders.length : '-'} />
        <Stat label="On the way" value={count((o) => o.status === 'shipped')} />
        <Stat label="Delivered" value={count((o) => o.status === 'delivered')} />
        <Stat label="Open refunds" value={count((o) => o.refund === 'pending')} />
      </div>
      <Card title="Recent orders" action={<Link href="/orders">View all</Link>}>
        <OrderTable orders={orders && orders.slice(0, 5)} />
      </Card>
    </Page>
  );
}
