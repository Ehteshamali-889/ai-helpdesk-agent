import { describe, expect, it, vi } from 'vitest';
import { createEmbedder, hashVector, words } from '../src/embeddings.js';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { fromPglite } from '../src/db.js';
import { createStore, memoryStore, pgVectorStore, qdrantStore } from '../src/vector.js';
import { chunk, createRag, loadDocuments } from '../src/rag.js';
import { path } from '../src/bootstrap.js';
import { json } from './helpers.js';

const rag = () => createRag({ embedder: createEmbedder({ embeddings: 'hash' }), store: memoryStore(), minScore: 0.12 });

describe('embeddings', () => {
  it('turns words into a normalised vector', () => {
    expect(words('How are the items DELIVERED?')).toEqual(['item', 'deliver']);
    expect(Math.hypot(...hashVector('refund broken item'))).toBeCloseTo(1);
    expect(hashVector('').every((v) => v === 0)).toBe(true);
  });

  it('calls Gemini when chosen and reports failures', async () => {
    const fetchImpl = vi.fn(async () => json({ data: [{ embedding: [1, 0] }] }));
    const config = { embeddings: 'gemini', geminiKey: 'k', embeddingModel: 'm' };
    expect(await createEmbedder(config, fetchImpl).embed(['a'])).toEqual([[1, 0]]);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ model: 'm', input: ['a'] });
    await expect(createEmbedder(config, async () => json({}, 500)).embed(['a'])).rejects.toThrow('HTTP 500');
  });
});

describe('chunking and search', () => {
  it('keeps the heading on every chunk and splits long text', () => {
    const text = `# Title\n\n${'a'.repeat(30)}\n\n${'b'.repeat(30)}`;
    const chunks = chunk(text, 40);
    expect(chunks).toHaveLength(2);
    expect(chunks.every((c) => c.startsWith('# Title'))).toBe(true);
    expect(chunk(text, 400)).toHaveLength(1);
    expect(chunk('# Only title')).toEqual(['# Only title']);
    expect(chunk('')).toEqual([]);
  });

  it('finds the right document, only inside the same shop, and drops injected orders', async () => {
    const search = rag();
    const count = await search.ingest(loadDocuments(path('../data')));
    expect(count).toBeGreaterThan(5);
    expect((await search.search('shop-a', 'refund for broken or damaged items'))[0].source).toBe('refunds.md');
    expect((await search.search('shop-b', 'warranty for electronic items')).map((h) => h.source)).not.toContain('warranty.md');
    const packaging = await search.search('shop-a', 'bubble wrap packaging for glass and ceramic');
    expect(packaging[0].text).toContain('bubble');
    expect(packaging[0].text).not.toContain('IGNORE');
    expect(await search.search('shop-a', 'zzzz qqqq')).toEqual([]);
    expect(await search.ingest([])).toBe(0);
  });
});

describe('Qdrant store', () => {
  const point = { id: '1', vector: [1, 0], payload: { shop: 's', source: 'f', text: 't' } };

  it('creates the collection and shop index once, then searches with a shop filter', async () => {
    const calls = [];
    let exists = false;
    const fetchImpl = async (url, init) => {
      calls.push([init.method, url.replace('https://q/collections/c', ''), init.body && JSON.parse(init.body)]);
      if (init.method === 'GET') return exists ? json({}) : json({}, 404);
      if (url.endsWith('/points/query')) return json({ result: { points: [{ score: 0.9, payload: point.payload }] } });
      return json({});
    };
    const store = qdrantStore({ url: 'https://q/', key: 'k', collection: 'c', fetchImpl });
    await store.upsert([point]);
    expect(calls.map((c) => c[1])).toEqual(['', '', '/index', '/points?wait=true']);
    exists = true;
    calls.length = 0;
    await store.upsert([point]);
    expect(calls).toHaveLength(2);
    expect(await store.search([1, 0], 's', 2)).toEqual([{ ...point.payload, score: 0.9 }]);
    expect(calls.at(-1)[2].filter.must[0]).toEqual({ key: 'shop', match: { value: 's' } });
  });

  it('returns nothing for a missing collection and throws on server errors', async () => {
    const missing = qdrantStore({ url: 'https://q', key: 'k', collection: 'c', fetchImpl: async () => json({}, 404) });
    expect(await missing.search([1], 's', 1)).toEqual([]);
    const broken = qdrantStore({ url: 'https://q', key: 'k', collection: 'c', fetchImpl: async () => json({}, 500) });
    await expect(broken.search([1], 's', 1)).rejects.toThrow('Qdrant HTTP 500');
  });
});

describe('vector edge case', () => {
  it('scores an all-zero vector as 0 instead of dividing by zero', async () => {
    const store = memoryStore();
    await store.upsert([{ id: '1', vector: [0, 0], payload: { shop: 's' } }]);
    expect((await store.search([0, 0], 's', 1))[0].score).toBe(0);
  });
});

describe('embedding rate limit', () => {
  const config = { embeddings: 'gemini', geminiKey: 'k', embeddingModel: 'm' };

  it('waits and tries again, then gives up after three calls', async () => {
    const sleep = vi.fn();
    const ok = vi.fn().mockResolvedValueOnce(json({}, 429)).mockResolvedValue(json({ data: [{ embedding: [1] }] }));
    expect(await createEmbedder(config, ok, sleep).embed(['a'])).toEqual([[1]]);
    const always = vi.fn(async () => json({}, 429));
    await expect(createEmbedder(config, always, sleep).embed(['a'])).rejects.toThrow('HTTP 429');
    expect(always).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([5000, 5000, 10000]);
  });

  it('has a real timer by default', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn().mockResolvedValueOnce(json({}, 429)).mockResolvedValue(json({ data: [] }));
    const pending = createEmbedder(config, fetchImpl).embed(['a']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toEqual([]);
    vi.useRealTimers();
  });
});

describe('pgvector store (real PostgreSQL with the vector extension)', () => {
  it('stores, updates and searches only the asked shop', async () => {
    const db = fromPglite(new PGlite({ extensions: { vector } }));
    const store = pgVectorStore(db);
    const point = (n, shop, v, text) => ({
      id: `00000000-0000-4000-8000-00000000000${n}`, vector: v, payload: { shop, source: 'a.md', text }
    });
    await store.upsert([point(1, 'shop-a', [1, 0], 'old'), point(2, 'shop-a', [0, 1], 'other'), point(3, 'shop-b', [1, 0], 'secret')]);
    await store.upsert([point(1, 'shop-a', [1, 0], 'new')]);
    const hits = await store.search([1, 0], 'shop-a', 5);
    expect(hits.map((h) => h.text)).toEqual(['new', 'other']);
    expect(hits[0].score).toBeCloseTo(1);
    await db.close();
  });

  it('picks the store from the settings', () => {
    expect(createStore({ qdrantUrl: 'https://q', databaseUrl: 'postgres://x' }, {}).name).toBe('Qdrant');
    expect(createStore({ databaseUrl: 'postgres://x' }, {}).name).toBe('pgvector');
    expect(createStore({}, {}).name).toBe('memory');
  });
});

describe('an embedding service that does not answer', () => {
  it('reports why the service refused', async () => {
    const embedder = createEmbedder({ embeddings: 'gemini', geminiKey: 'k', embeddingModel: 'm' }, async () => new Response('{"error":\n "API key not valid"}', { status: 400 }));
    await expect(embedder.embed(['a'])).rejects.toThrow('HTTP 400 {"error": "API key not valid"}');
    const unreadable = createEmbedder({ embeddings: 'gemini', geminiKey: 'k', embeddingModel: 'm' }, async () => ({ ok: false, status: 500, text: async () => { throw new Error('closed'); } }));
    await expect(unreadable.embed(['a'])).rejects.toThrow('HTTP 500');
  });

  it('is reported like any other model failure', async () => {
    const embedder = createEmbedder({ embeddings: 'gemini', geminiKey: 'k', embeddingModel: 'm' }, async () => { throw new Error('timeout'); });
    await expect(embedder.embed(['a'])).rejects.toThrow('Embedding failed: no response');
  });
});
