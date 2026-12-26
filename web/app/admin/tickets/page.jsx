'use client';
import { DeskPage } from '../../../lib/desk.jsx';
import { SHOPS } from '../../../lib/shops.js';
import { Card, Table } from '../../../lib/ui.jsx';

export default function TicketsPage() {
  return (
    <DeskPage title="Tickets" about="Questions the assistant passed to a person." needs={['tickets']}>
      {({ tickets }) => (
        <Card>
          <Table
            head={['Ticket', 'Subject', 'Customer', 'Store']}
            empty="No tickets yet"
            rows={tickets.map((t) => ({ key: t.id, cells: [`#${t.id}`, t.subject, t.customer, SHOPS[t.shop]] }))}
          />
        </Card>
      )}
    </DeskPage>
  );
}
