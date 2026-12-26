// Vector stores with the same two methods: upsert(points) and search(vector, shop, limit).
// All ALWAYS filter by shop, so one shop can never read another shop's documents.
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const norm = (a) => Math.sqrt(dot(a, a)) || 1;

export function memoryStore() {
  const points = new Map();
  return {
    name: 'memory',
    async upsert(list) {
      for (const point of list) points.set(point.id, point);
    },
    async search(vector, shop, limit) {
      return [...points.values()]
        .filter((p) => p.payload.shop === shop)
        .map((p) => ({ ...p.payload, score: dot(vector, p.vector) / (norm(vector) * norm(p.vector)) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
    }
  };
}

export function qdrantStore({ url, key, collection, fetchImpl = fetch }) {
  const base = `${url.replace(/\/$/, '')}/collections/${collection}`;

  async function call(path, method, body) {
    const response = await fetchImpl(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'api-key': key },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok && response.status !== 404) throw new Error(`Qdrant HTTP ${response.status}`);
    return { found: response.status !== 404, data: response.ok ? await response.json() : null };
  }

  return {
    name: 'Qdrant',
    async upsert(list) {
      const { found } = await call('', 'GET');
      if (!found) {
        await call('', 'PUT', { vectors: { size: list[0].vector.length, distance: 'Cosine' } });
        await call('/index', 'PUT', { field_name: 'shop', field_schema: 'keyword' });
      }
      await call('/points?wait=true', 'PUT', { points: list });
    },
    async search(vector, shop, limit) {
      const { data } = await call('/points/query', 'POST', {
        query: vector,
        limit,
        with_payload: true,
        filter: { must: [{ key: 'shop', match: { value: shop } }] }
      });
      return (data?.result?.points ?? []).map((p) => ({ ...p.payload, score: p.score }));
    }
  };
}

// pgvector: vectors live in the same PostgreSQL database (Neon). <=> is cosine distance.
// No index: with a few dozen chunks an exact search is fast and always finds the true neighbours.
export function pgVectorStore(db) {
  let ready = false;
  async function prepare() {
    if (ready) return;
    await db.query('CREATE EXTENSION IF NOT EXISTS vector');
    await db.query(`CREATE TABLE IF NOT EXISTS vectors (
      id uuid PRIMARY KEY, shop text NOT NULL, source text NOT NULL, content text NOT NULL,
      embedding vector NOT NULL)`);
    ready = true;
  }

  return {
    name: 'pgvector',
    async upsert(list) {
      await prepare();
      for (const { id, vector, payload } of list) {
        await db.query(
          `INSERT INTO vectors (id, shop, source, content, embedding) VALUES ($1,$2,$3,$4,$5::vector)
           ON CONFLICT (id) DO UPDATE SET content = EXCLUDED.content, embedding = EXCLUDED.embedding`,
          [id, payload.shop, payload.source, payload.text, JSON.stringify(vector)]
        );
      }
    },
    async search(vector, shop, limit) {
      await prepare();
      const { rows } = await db.query(
        `SELECT shop, source, content AS text, 1 - (embedding <=> $1::vector) AS score
         FROM vectors WHERE shop = $2 ORDER BY embedding <=> $1::vector LIMIT $3`,
        [JSON.stringify(vector), shop, limit]
      );
      return rows;
    }
  };
}

// Qdrant when QDRANT_URL is set, otherwise pgvector in your database, otherwise memory (tests only).
export function createStore({ qdrantUrl, qdrantKey, qdrantCollection, databaseUrl }, db, fetchImpl) {
  if (qdrantUrl) return qdrantStore({ url: qdrantUrl, key: qdrantKey, collection: qdrantCollection, fetchImpl });
  return databaseUrl ? pgVectorStore(db) : memoryStore();
}
