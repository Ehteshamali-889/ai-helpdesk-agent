// Small building blocks every page shares, so equal things look equal.
export const words = (value) => String(value).replaceAll('_', ' ');

const ICONS = {
  home: 'M3 11l9-7 9 7M5 10v10h14V10',
  chat: 'M4 5h16v11H9l-5 4z',
  store: 'M4 8h16l-1 12H5zM9 8V6a3 3 0 0 1 6 0v2',
  box: 'M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4 8-4M12 11v10',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  refund: 'M9 7L4 12l5 5M4 12h11a5 5 0 0 1 0 10h-2',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM3 21a6 6 0 0 1 12 0M17 11a3 3 0 0 0 0-6M18 15a5 5 0 0 1 3 5',
  mail: 'M3 6h18v12H3zM3 7l9 7 9-7',
  ticket: 'M4 6h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4z',
  check: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
  gauge: 'M4 18a8 8 0 1 1 16 0M12 18l4-5'
};
export function Icon({ name }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

const TONE = { blocked: 'stop', rejected: 'stop', failed: 'stop', pending: 'wait', needs_approval: 'wait', queued: 'wait', processing: 'wait', shipped: 'info' };
export const Status = ({ value }) => <span className={`tag ${TONE[value] ?? 'ok'}`}>{words(value)}</span>;

export function Page({ title, about, actions, children }) {
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{title}</h1>
          {about && <p className="muted">{about}</p>}
        </div>
        {actions && <div className="row">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

export function Card({ title, action, children }) {
  return (
    <section className="card">
      {title && (
        <div className="card-head">
          <h2>{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export const Stat = ({ label, value, note }) => (
  <div className="stat">
    <span className="muted">{label}</span>
    <strong>{value}</strong>
    {note && <span className="muted small">{note}</span>}
  </div>
);

export function Table({ head, rows, empty }) {
  if (!rows.length) return <p className="empty-note">{empty}</p>;
  return (
    <div className="scroll">
      <table>
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map(({ key, cells, selected }) => (
            <tr key={key} className={selected ? 'chosen' : undefined}>{cells.map((cell, i) => <td key={head[i]}>{cell}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Where an order is on its way to the customer.
const STEPS = ['processing', 'shipped', 'delivered'];
export function Route({ status }) {
  if (!STEPS.includes(status)) return <Status value={status} />;
  const reached = STEPS.indexOf(status);
  return (
    <span className="route" role="img" aria-label={`Order ${status}`}>
      {STEPS.map((step, i) => <span key={step} className={i <= reached ? 'stop-on' : 'stop-off'}>{step}</span>)}
    </span>
  );
}
