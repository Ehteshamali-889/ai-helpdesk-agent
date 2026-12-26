'use client';
import Link from 'next/link';
import { DeskPage } from '../../lib/desk.jsx';
import { Card, Stat } from '../../lib/ui.jsx';

const STAGES = ['processing', 'shipped', 'delivered', 'refunded'];

export default function OverviewPage() {
  return (
    <DeskPage title="Overview" about="What is waiting for a person, and how the desk is doing." needs={['approvals', 'emails', 'orders', 'customers', 'tickets', 'stats']}>
      {({ approvals, emails, orders, customers, tickets, stats }) => {
        const refunds = approvals.filter((a) => a.status === 'pending');
        const held = emails.filter((m) => m.status === 'needs_approval');
        const count = (stage) => orders.filter((o) => o.status === stage).length;
        const waiting = [
          ...refunds.map((a) => ({ key: `r${a.id}`, href: '/admin/approvals', text: `Refund of Rs ${a.amount} for order ${a.order_id}` })),
          ...held.map((m) => ({ key: `m${m.id}`, href: '/admin/inbox', text: `Reply to ${m.sender} needs review` }))
        ];
        return (
          <>
            <div className="stats">
              <Stat label="Refunds waiting" value={refunds.length} />
              <Stat label="Replies to review" value={held.length} />
              <Stat label="Support tickets" value={tickets.length} />
              <Stat label="Customers" value={customers.length} />
            </div>
            <div className="split">
              <Card title="Orders by stage" action={<Link href="/admin/orders">All orders</Link>}>
                <div className="bars">
                  {STAGES.map((stage) => (
                    <div key={stage} className="bar">
                      <span>{stage}</span>
                      <meter min="0" max={orders.length || 1} value={count(stage)} aria-label={`${stage} orders`} />
                      <span className="num">{count(stage)}</span>
                    </div>
                  ))}
                </div>
              </Card>
              <Card title="Needs attention">
                {!waiting.length && <p className="empty-note">Nothing is waiting</p>}
                <ul className="list">
                  {waiting.map((w) => <li key={w.key}><Link href={w.href}>{w.text}</Link></li>)}
                </ul>
              </Card>
            </div>
            <Card title="Models" action={<Link href="/admin/usage">Details</Link>}>
              {!stats.providers.length && <p className="empty-note">No model calls yet</p>}
              <ul className="list">
                {stats.providers.map((p) => <li key={p.name}>{p.name}: {p.calls} calls, {p.failures} failed, typical reply {p.p50ms} ms</li>)}
              </ul>
            </Card>
          </>
        );
      }}
    </DeskPage>
  );
}
