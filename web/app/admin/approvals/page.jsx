'use client';
import { api } from '../../../lib/api.js';
import { DeskPage } from '../../../lib/desk.jsx';
import { SHOPS } from '../../../lib/shops.js';
import { Card, Status, Table } from '../../../lib/ui.jsx';

export default function ApprovalsPage() {
  return (
    <DeskPage title="Refunds" about="The assistant can ask for a refund. Only a person can give it." needs={['approvals']}>
      {({ approvals }, run) => {
        const decide = (id, approve) => run(() => api(`/api/approvals/${id}/decision`, { body: { approve } }));
        return (
          <Card>
            <Table
              head={['Request', 'Order', 'Store', 'Reason', 'Amount', 'Decision']}
              empty="No refund requests yet"
              rows={approvals.map((a) => ({
                key: a.id,
                cells: [`#${a.id}`, a.order_id, SHOPS[a.shop], a.reason, `Rs ${a.amount}`, a.status === 'pending' ? (
                  <span className="row">
                    <button type="button" className="primary" onClick={() => decide(a.id, true)}>Approve</button>
                    <button type="button" onClick={() => decide(a.id, false)}>Reject</button>
                  </span>
                ) : <Status value={a.status} />]
              }))}
            />
          </Card>
        );
      }}
    </DeskPage>
  );
}
