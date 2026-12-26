'use client';
import { useEffect, useRef, useState } from 'react';
import { api, streamChat } from '../../lib/api.js';
import { useCached } from '../../lib/cache.js';
import { OrderList, useOrders } from '../../lib/orders.jsx';
import { useSession } from '../../lib/session.jsx';

const POLICY = 'What is the refund policy for broken items?';

export default function ChatPage() {
  const { user } = useSession();
  const { orders, error: ordersError, load: loadOrders } = useOrders();
  const [sessionId] = useState(() => `web-${Math.random().toString(36).slice(2)}`);
  const [messages, setMessages] = useCached('messages', []);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const log = useRef(null);

  // Keep the newest message in view.
  useEffect(() => {
    log.current.scrollTop = log.current.scrollHeight;
  }, [messages]);

  const latest = orders?.[0];
  const received = orders?.find((o) => o.status === 'delivered') ?? latest;
  const samples = latest
    ? [`Where is my order ${latest.id}?`, POLICY, `Order ${received.id} arrived broken, I want my money back`]
    : [POLICY];

  async function rate(index, rating) {
    setError('');
    try {
      await api('/api/feedback', { body: { traceId: messages[index].meta.traceId, rating } });
      setMessages((list) => list.map((m, i) => (i === index ? { ...m, rating } : m)));
    } catch (e) {
      setError(e.message);
    }
  }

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
        {
          onStatus: (status) => update((last) => ({ ...last, status })),
          onToken: (token) => update((last) => ({ ...last, text: last.text + token })),
          onReset: () => update((last) => ({ ...last, text: '' }))
        }
      );
      // "done" holds the final checked answer, which replaces whatever was streamed.
      const { answer, ...details } = meta;
      update((last) => ({ ...last, text: answer ?? last.text, meta: details }));
      // The answer may have asked for a refund, so show the new status.
      await loadOrders();
    } catch (e) {
      setError(e.message);
      // Drop the empty reply so it does not look as if the assistant is still working.
      setMessages((list) => list.filter((m) => m.text));
    }
    setBusy(false);
  }

  return (
    <div className="desk">
      <aside>
        <h2>Your orders</h2>
        <OrderList orders={orders} />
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
              <p className={m.text ? undefined : 'muted'}>{m.text || `${m.status ?? 'Thinking'}…`}</p>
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
              {m.meta?.traceId && (
                <div className="rate">
                  {[[1, 'Helpful'], [-1, 'Not helpful']].map(([rating, label]) => (
                    <button key={rating} type="button" aria-pressed={m.rating === rating} onClick={() => rate(i, rating)}>{label}</button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
        {(error || ordersError) && <p className="error">{error || ordersError}</p>}
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send(text); }}>
          <input className="grow" aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask about an order or a policy" />
          <button className="primary" disabled={busy}>Send</button>
        </form>
      </section>
    </div>
  );
}
