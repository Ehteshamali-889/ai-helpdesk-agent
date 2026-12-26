'use client';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import SignedIn from '../../lib/signed-in.jsx';

const words = (value) => String(value).replaceAll('_', ' ');
const TONE = { blocked: 'stop', pending: 'wait', needs_approval: 'wait', queued: 'wait', rejected: 'stop', failed: 'stop' };
const Status = ({ value }) => <span className={`tag ${TONE[value] ?? 'ok'}`}>{words(value)}</span>;

const SAMPLE = { shop: 'shop-a', sender: 'sara@example.com', body: 'How many working days does standard delivery take?' };

export default function AdminPage() {
  return (
    <SignedIn>
      {(user, signOut) => (user.admin ? <Desk signOut={signOut} /> : (
        <div className="gate">
          <h1>Admins only</h1>
          <p className="muted">{user.email} is not an admin account.</p>
          <p><a href="/">Back to chat</a></p>
          <button type="button" onClick={signOut}>Sign out</button>
        </div>
      ))}
    </SignedIn>
  );
}

function Desk({ signOut }) {
  const [data, setData] = useState(null);
  const [mail, setMail] = useState(SAMPLE);
  const [order, setOrder] = useState({ customer: '', item: '', total: '' });
  const [note, setNote] = useState('');

  async function load() {
    const [approvals, emails, stats, customers] = await Promise.all(
      ['/api/approvals', '/api/emails', '/api/stats', '/api/customers'].map((path) => api(path))
    );
    setData({ approvals: approvals.approvals, emails: emails.emails, stats, customers: customers.customers });
  }

  // Every button does one thing, then reloads the lists.
  async function run(action) {
    setNote('');
    try {
      if (action) await action();
      await load();
    } catch (e) {
      setNote(e.message);
    }
  }

  useEffect(() => { run(); }, []);

  const addOrder = (event) => {
    event.preventDefault();
    run(async () => {
      await api(`/api/customers/${order.customer}/orders`, { body: { item: order.item, total: Number(order.total) } });
      setOrder({ customer: '', item: '', total: '' });
    });
  };
  const decide = (kind, id, approve) => run(() => api(`/api/${kind}/${id}/decision`, { body: { approve } }));
  const buttons = (kind, id) => (
    <span className="row">
      <button className="primary" onClick={() => decide(kind, id, true)}>Approve</button>
      <button onClick={() => decide(kind, id, false)}>Reject</button>
    </span>
  );
  const sendEmail = (event) => {
    event.preventDefault();
    run(() => api('/api/emails', { body: { ...mail, messageId: `web-${Date.now()}` } }));
  };

  return (
    <div className="admin">
      <div className="heading">
        <h1>Admin desk</h1>
        <p className="muted">Refunds and replies wait here until a person decides.</p>
      </div>
      <div className="row toolbar">
        <button className="primary" onClick={() => run()}>Refresh</button>
        <button onClick={() => run(() => api('/api/tick', { body: {} }))}>Process emails now</button>
        <button onClick={signOut}>Sign out</button>
        {note && <span className="error">{note}</span>}
      </div>
      {data && (
        <>
          <section>
            <h2>Customers</h2>
            {data.customers.map((c) => (
              <article key={c.id} className="item">
                <div>
                  <strong>{c.name}</strong> <span className="muted">{c.email} · {c.shop} · {c.orders} orders</span>
                </div>
                <Status value={c.active ? 'active' : 'blocked'} />
                {!c.admin && (
                  <button onClick={() => run(() => api(`/api/customers/${c.id}/status`, { body: { active: !c.active } }))}>
                    {c.active ? 'Block' : 'Unblock'}
                  </button>
                )}
              </article>
            ))}
            <form className="row" onSubmit={addOrder}>
              <select aria-label="Customer" required value={order.customer} onChange={(e) => setOrder({ ...order, customer: e.target.value })}>
                <option value="">Choose customer</option>
                {data.customers.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.shop})</option>)}
              </select>
              <input aria-label="Item" required placeholder="Item" value={order.item} onChange={(e) => setOrder({ ...order, item: e.target.value })} />
              <input aria-label="Price" required type="number" min="1" placeholder="Price (Rs)" value={order.total} onChange={(e) => setOrder({ ...order, total: e.target.value })} />
              <button>Add order</button>
            </form>
          </section>
          <section>
            <h2>Refund approvals</h2>
            {!data.approvals.length && <p className="muted">No refund requests yet</p>}
            {data.approvals.map((a) => (
              <article key={a.id} className="item">
                <div>
                  <strong>Order {a.order_id}</strong> <span className="muted">#{a.id} · {a.shop}</span>
                  <p>{a.reason}</p>
                </div>
                <strong className="number">Rs {a.amount}</strong>
                {a.status === 'pending' ? buttons('approvals', a.id) : <Status value={a.status} />}
              </article>
            ))}
          </section>
          <section>
            <h2>Email automation</h2>
            <form className="mail" onSubmit={sendEmail}>
              <label className="field">From<input aria-label="Sender" value={mail.sender} onChange={(e) => setMail({ ...mail, sender: e.target.value })} /></label>
              <label className="field">Message<textarea aria-label="Email text" value={mail.body} onChange={(e) => setMail({ ...mail, body: e.target.value })} /></label>
              <button>Simulate incoming email</button>
            </form>
            {!data.emails.length && <p className="muted">No emails yet</p>}
            {data.emails.map((m) => (
              <article key={m.id} className="item">
                <div>
                  <strong>{m.sender}</strong> <span className="muted">{[m.category, m.urgency, m.reason].filter(Boolean).map(words).join(' · ')}</span>
                  <p>{m.body}</p>
                  {m.draft && <p className="draft"><span className="muted small">Draft reply</span><br />{m.draft}</p>}
                </div>
                <Status value={m.status} />
                {m.status === 'needs_approval' && buttons('emails', m.id)}
              </article>
            ))}
          </section>
          <section>
            <h2>Cost and speed</h2>
            <div className="scroll">
              <table>
                <thead><tr><th>Provider</th><th>Calls</th><th>Failed</th><th>Tokens</th><th>USD if paid</th><th>p50 ms</th><th>p95 ms</th></tr></thead>
                <tbody>
                  {data.stats.providers.map((p) => (
                    <tr key={p.name}>
                      <td>{p.name}</td><td>{p.calls}</td><td>{p.failures}</td><td>{p.tokens}</td><td>{p.cost.toFixed(5)}</td><td>{p.p50ms}</td><td>{p.p95ms}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small">
              {Object.entries(data.stats.events).map(([name, count]) => `${words(name)}: ${count}`).join(' · ')}
            </p>
          </section>
        </>
      )}
    </div>
  );
}
