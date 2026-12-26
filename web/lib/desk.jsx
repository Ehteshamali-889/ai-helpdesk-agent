// Everything the admin pages share: one load of the desk's data, actions and the access check.
import { useEffect, useState } from 'react';
import { api } from './api.js';
import { useCached } from './cache.js';
import { useSession } from './session.jsx';
import { Page } from './ui.jsx';

const SOURCES = {
  approvals: ['/api/approvals', 'approvals'],
  emails: ['/api/emails', 'emails'],
  stats: ['/api/stats'],
  customers: ['/api/customers', 'customers'],
  orders: ['/api/admin/orders', 'orders'],
  tickets: ['/api/tickets', 'tickets'],
  traces: ['/api/traces', 'traces']
};

export function AdminOnly({ children }) {
  const { user } = useSession();
  if (user.admin) return children;
  return (
    <div className="gate">
      <h1>Admins only</h1>
      <p className="muted">{user.email} is not an admin account.</p>
    </div>
  );
}

function Loader({ title, about, actions, needs, children }) {
  const [data, setData] = useCached(`desk:${needs.join()}`, null);
  const [note, setNote] = useState('');

  // Every button does one thing, then reloads what this page shows.
  async function run(action) {
    setNote('');
    try {
      if (action) await action();
      const loaded = await Promise.all(needs.map(async (name) => {
        const [path, field] = SOURCES[name];
        const body = await api(path);
        return [name, field ? body[field] : body];
      }));
      setData(Object.fromEntries(loaded));
    } catch (e) {
      setNote(e.message);
    }
  }

  useEffect(() => { run(); }, []);

  return (
    <Page title={title} about={about} actions={<>{actions?.(run)}<button type="button" onClick={() => run()}>Refresh</button></>}>
      {note && <p className="error" role="alert">{note}</p>}
      {!data && !note && <p className="muted">Loading</p>}
      {data && children(data, run)}
    </Page>
  );
}

export const DeskPage = (props) => (
  <AdminOnly><Loader {...props} /></AdminOnly>
);
