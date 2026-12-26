'use client';
import { useEffect, useRef, useState } from 'react';
import { api, streamChat } from '../lib/api.js';
import SignedIn from '../lib/signed-in.jsx';

const POLICY = 'What is the refund policy for broken items?';

export default function ChatPage() {
  return <SignedIn>{(user, signOut) => <Chat user={user} signOut={signOut} />}</SignedIn>;
}

function Chat({ user, signOut }) {
  const [orders, setOrders] = useState([]);
  const [sessionId] = useState(() => `web-${Math.random().toString(36).slice(2)}`);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const log = useRef(null);

  // Keep the newest message in view.
  useEffect(() => {
    log.current.scrollTop = log.current.scrollHeight;
  }, [messages]);

  useEffect(() => {
    api('/api/orders').then((data) => setOrders(data.orders)).catch((e) => setError(e.message));
  }, []);

  const latest = orders[0];
  const samples = latest
    ? [`Where is my order ${latest.id}?`, POLICY, `Order ${latest.id} arrived broken, I want my money back`]
    : [POLICY];

  async function send(message) {
    if (!message.trim()) return;
    setBusy(true);
    setError('');
    setText('');
    setMessages((list) => [...list, { role: 'user', text: message }, { role: 'assistant', text: '' }]);
    const update = (change) => setMessages((list) => [...list.slice(0, -1), change(list.at(-1))]);
    try {
      const meta = await streamChat(
        { sessionId, message },
        { onToken: (token) => update((last) => ({ ...last, text: last.text + token })) }
      );
      update((last) => ({ ...last, meta }));
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  }

  return (
    <div className="desk">
      <aside>
        <strong>{user.name}</strong>
        <p className="muted small">{user.email} · {user.shop}</p>
        <button type="button" onClick={signOut}>Sign out</button>
        <h2>Your orders</h2>
        {!orders.length && <p className="muted small">No orders yet</p>}
        {orders.map((o) => (
          <p key={o.id} className="small">#{o.id} {o.item}<br /><span className="muted">Rs {o.total} · {o.status}</span></p>
        ))}
        <h2>Try asking</h2>
        <div className="samples">
          {samples.map((s) => (
            <button key={s} type="button" disabled={busy} onClick={() => send(s)}>{s}</button>
          ))}
        </div>
      </aside>

      <section className="chat">
        <div className="log" ref={log} aria-live="polite">
          {!messages.length && (
            <div className="empty">
              <h1>Ask about an order or a shop policy</h1>
              <p className="muted">
                {user.admin ? 'Each answer shows which model, tools and documents produced it.' : 'Track an order, check a policy or ask for a refund.'}
              </p>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`message ${m.role}`}>
              <p>{m.text || '…'}</p>
              {m.meta && (user.admin || m.meta.approvalId || m.meta.blocked) && (
                <div className="trace">
                  {m.meta.approvalId && <span className="tag wait">Needs a person</span>}
                  {m.meta.blocked && <span className="tag stop">Stopped</span>}
                  <span>
                    {[
                      m.meta.provider && `model: ${m.meta.provider} / ${m.meta.model}`,
                      m.meta.tools?.length && `tools: ${m.meta.tools.join(', ')}`,
                      m.meta.sources?.length && `sources: ${m.meta.sources.join(', ')}`,
                      m.meta.tokens && `${m.meta.tokens} tokens`,
                      m.meta.approvalId && `waiting for approval #${m.meta.approvalId}`,
                      m.meta.cached && 'from cache',
                      m.meta.blocked && 'blocked by guard'
                    ].filter(Boolean).join(' · ')}
                  </span>
                </div>
              )}
            </div>
          ))}
        </div>
        {error && <p className="error">{error}</p>}
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send(text); }}>
          <input className="grow" aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask about an order or a policy" />
          <button className="primary" disabled={busy}>Send</button>
        </form>
      </section>
    </div>
  );
}
