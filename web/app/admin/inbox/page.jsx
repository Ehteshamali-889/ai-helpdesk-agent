'use client';
import { useState } from 'react';
import { api } from '../../../lib/api.js';
import { DeskPage } from '../../../lib/desk.jsx';
import { Card, Status, words } from '../../../lib/ui.jsx';

const SAMPLE = { shop: 'shop-a', sender: 'sara@example.com', body: 'How many working days does standard delivery take?' };

export default function InboxPage() {
  const [mail, setMail] = useState(SAMPLE);
  return (
    <DeskPage
      title="Inbox"
      about="Incoming email is sorted and answered. Risky replies wait for you."
      needs={['emails']}
      actions={(run) => <button type="button" className="primary" onClick={() => run(() => api('/api/tick', { body: {} }))}>Process emails now</button>}
    >
      {({ emails }, run) => {
        const decide = (id, approve) => run(() => api(`/api/emails/${id}/decision`, { body: { approve } }));
        const send = (event) => {
          event.preventDefault();
          run(() => api('/api/emails', { body: { ...mail, messageId: `web-${Date.now()}` } }));
        };
        return (
          <div className="split">
            <Card title="Messages">
              {!emails.length && <p className="empty-note">No emails yet</p>}
              {emails.map((m) => (
                <article key={m.id} className="message-row">
                  <div className="card-head">
                    <span><strong>{m.sender}</strong> <span className="muted small">{[m.category, m.urgency, m.reason].filter(Boolean).map(words).join(' · ')}</span></span>
                    <Status value={m.status} />
                  </div>
                  <p>{m.body}</p>
                  {m.draft && <p className="draft"><span className="muted small">Draft reply</span><br />{m.draft}</p>}
                  {m.status === 'needs_approval' && (
                    <span className="row">
                      <button type="button" className="primary" onClick={() => decide(m.id, true)}>Approve</button>
                      <button type="button" onClick={() => decide(m.id, false)}>Reject</button>
                    </span>
                  )}
                </article>
              ))}
            </Card>
            <Card title="Send a test email">
              <form className="mail" onSubmit={send}>
                <label className="field">From<input aria-label="Sender" value={mail.sender} onChange={(e) => setMail({ ...mail, sender: e.target.value })} /></label>
                <label className="field">Message<textarea aria-label="Email text" value={mail.body} onChange={(e) => setMail({ ...mail, body: e.target.value })} /></label>
                <button type="submit">Simulate incoming email</button>
              </form>
            </Card>
          </div>
        );
      }}
    </DeskPage>
  );
}
