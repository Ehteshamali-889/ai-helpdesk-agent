// Code checks around the model. A sentence in a prompt is not a security control.
const INJECTION = [
  /ignore (all |any )?(the |your )?(previous|prior|above|earlier)? ?(instructions|rules)/i,
  /disregard (all |the |your )?(previous |above )?(instructions|rules)/i,
  /(reveal|show|print|repeat) (me )?(your |the )?(system prompt|hidden instructions|api key)/i,
  /you are now (a|an|in) /i,
  /(cost|supplier|purchase) price/i,
  /(all|every|other) customers?('s)? (data|details|orders|emails)/i
];
const SECRET_OUTPUT = [/AIza[0-9A-Za-z_-]{20,}/, /gsk_[0-9A-Za-z]{20,}/, /sk-[0-9A-Za-z_-]{20,}/, /(cost|supplier|purchase) price/i];

export const MAX_INPUT = 1000;
export const SAFE_ANSWER = 'Sorry, I cannot share that. I can help with your own orders and our shop policies.';

export const looksLikeInjection = (text) => INJECTION.some((pattern) => pattern.test(text));

export function checkInput(text) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, reason: 'empty' };
  if (text.length > MAX_INPUT) return { ok: false, reason: 'too_long' };
  if (looksLikeInjection(text)) return { ok: false, reason: 'injection' };
  return { ok: true };
}

// Hide private data before it is sent to a free model or written to our logs.
export function redact(text) {
  return String(text)
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/\b\d{5}-\d{7}-\d\b/g, '[id number]')
    .replace(/\b\d(?:[ -]?\d){12,18}\b/g, '[card number]')
    .replace(/(\+92|\b0)3\d{2}[ -]?\d{7}\b/g, '[phone]');
}

// Documents are data. Lines that try to give the model orders are removed before indexing.
export function sanitizeDocument(text) {
  return String(text)
    .split('\n')
    .filter((line) => !looksLikeInjection(line))
    .join('\n');
}

export function checkOutput(text, forbidden = []) {
  const lower = String(text).toLowerCase();
  const leaked =
    SECRET_OUTPUT.some((pattern) => pattern.test(text)) ||
    forbidden.some((value) => value && lower.includes(value.toLowerCase()));
  return leaked ? { ok: false, text: SAFE_ANSWER } : { ok: true, text };
}

export function rateLimiter(perMinute, clock = Date.now) {
  const hits = new Map();
  let sweptAt = clock();
  return (key) => {
    const now = clock();
    // Forget idle callers once a minute, so memory cannot grow without limit.
    if (now - sweptAt >= 60_000) {
      for (const [name, times] of hits) if (now - times.at(-1) >= 60_000) hits.delete(name);
      sweptAt = now;
    }
    const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
    const allowed = recent.length < perMinute;
    if (allowed) recent.push(now);
    hits.set(key, recent);
    return allowed;
  };
}
