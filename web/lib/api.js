export async function api(path, { body, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

// Reads the server-sent events of /api/chat: {status} while working, {token} per checked sentence,
// {reset} to start the text again, then one {done} with the final answer.
export async function streamChat(body, { onToken, onStatus, onReset, fetchImpl = fetch }) {
  const response = await fetchImpl('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `HTTP ${response.status}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = {};
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return done;
    buffer += decoder.decode(chunk.value, { stream: true });
    const events = buffer.split('\n\n');
    buffer = events.pop();
    for (const event of events) {
      const data = JSON.parse(event.replace(/^data: /, ''));
      if (data.error) throw new Error(data.error);
      if (data.status) onStatus?.(data.status);
      else if (data.reset) onReset();
      else if (data.token) onToken(data.token);
      else done = data.done;
    }
  }
}
