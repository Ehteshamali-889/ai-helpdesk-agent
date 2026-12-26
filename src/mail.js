// Real email through Brevo's free HTTP API, and the reader for its inbound webhook.
export function createMailer({ apiKey, from, fromName = 'Support', fetchImpl = fetch } = {}) {
  // Without a key the reply is only recorded, which is what local runs and tests want.
  if (!apiKey || !from) return null;
  return async ({ to, subject, text }) => {
    const response = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sender: { email: from, name: fromName }, to: [{ email: to }], subject, textContent: text }),
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) throw new Error(`Mail provider HTTP ${response.status}`);
  };
}

// Brevo posts { items: [{ MessageId, From: { Address }, RawTextBody, ExtractedMarkdownMessage }] }.
export function inboundEmails(payload, shop) {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  return items
    .map((item) => ({
      messageId: String(item.MessageId ?? '').slice(0, 200),
      shop,
      sender: String(item.From?.Address ?? '').trim().toLowerCase(),
      body: String(item.ExtractedMarkdownMessage || item.RawTextBody || '').slice(0, 10000)
    }))
    .filter((m) => m.messageId && m.sender.includes('@') && m.body.trim());
}
