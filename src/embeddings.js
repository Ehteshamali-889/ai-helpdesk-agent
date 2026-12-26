// Text -> numbers. Two choices:
//  gemini: a real embedding model (understands meaning)
//  hash:   offline word matching, used for tests and when there is no key
import { LlmUnavailableError } from './llm.js';

const STOP = new Set('a an and are be can do does for from how i in is it my of on or our the to we what when where which with you your'.split(' '));

export function words(text) {
  return String(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP.has(w))
    .map((w) => (w.length > 3 ? w.replace(/(ies|es|s|ed|ing)$/, '') : w));
}

export function hashVector(text, size = 4096) {
  const vector = new Array(size).fill(0);
  for (const word of words(text)) {
    // FNV-1a: spreads words evenly, so unrelated words rarely share a slot.
    let hash = 2166136261;
    for (const char of word) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
    vector[hash % size] += 1;
  }
  const length = Math.hypot(...vector) || 1;
  return vector.map((v) => v / length);
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createEmbedder({ embeddings, geminiKey, embeddingModel }, fetchImpl = fetch, sleep = pause) {
  if (embeddings !== 'gemini') {
    return { name: 'hash', embed: async (texts) => texts.map((t) => hashVector(t)) };
  }
  return {
    name: 'gemini',
    async embed(texts) {
      const request = () => fetchImpl('https://generativelanguage.googleapis.com/v1beta/openai/embeddings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${geminiKey}` },
        body: JSON.stringify({ model: embeddingModel, input: texts }),
        signal: AbortSignal.timeout(20_000)
      }).catch(() => {
        throw new LlmUnavailableError('Embedding failed: no response');
      });
      let response = await request();
      // Free tiers limit requests per minute: wait and try twice more.
      for (let attempt = 1; attempt <= 2 && response.status === 429; attempt += 1) {
        await sleep(attempt * 5000);
        response = await request();
      }
      // Same error type as a chat model failure, so callers answer politely or retry later.
      if (!response.ok) {
        // The provider's reason (bad key, region, quota) makes the log actionable.
        const reason = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
        throw new LlmUnavailableError(`Embedding failed: HTTP ${response.status} ${reason}`);
      }
      const data = await response.json();
      return data.data.map((item) => item.embedding);
    }
  };
}
