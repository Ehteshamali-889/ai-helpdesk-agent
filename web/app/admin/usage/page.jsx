'use client';
import { DeskPage } from '../../../lib/desk.jsx';
import { Card, Stat, Table, words } from '../../../lib/ui.jsx';

export default function UsagePage() {
  return (
    <DeskPage title="Cost and speed" about="From every model call the app has made." needs={['stats']}>
      {({ stats }) => {
        const total = (field) => stats.providers.reduce((sum, p) => sum + p[field], 0);
        const events = Object.entries(stats.events);
        return (
          <>
            <div className="stats">
              <Stat label="Model calls" value={total('calls')} />
              <Stat label="Failed calls" value={total('failures')} />
              <Stat label="Tokens" value={total('tokens')} />
              <Stat label="Cost if paid" value={`$${total('cost').toFixed(5)}`} />
            </div>
            <Card title="By provider">
              <Table
                head={['Provider', 'Calls', 'Failed', 'Tokens', 'USD if paid', 'p50 ms', 'p95 ms']}
                empty="No model calls yet"
                rows={stats.providers.map((p) => ({ key: p.name, cells: [p.name, p.calls, p.failures, p.tokens, p.cost.toFixed(5), p.p50ms, p.p95ms] }))}
              />
            </Card>
            <Card title="Safety and system events">
              <Table head={['Event', 'Times']} empty="Nothing recorded yet" rows={events.map(([name, count]) => ({ key: name, cells: [words(name), count] }))} />
            </Card>
          </>
        );
      }}
    </DeskPage>
  );
}
