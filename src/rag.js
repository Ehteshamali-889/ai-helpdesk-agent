// RAG = find the right pieces of our own documents and give them to the model.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanitizeDocument } from './guards.js';

// Split by paragraph, then glue small paragraphs together up to maxChars.
export function chunk(text, maxChars = 400) {
  const [title, ...paragraphs] = text.split(/\n\s*\n|\n(?=# )|(?<=^# .*)\n/m).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let current = '';
  for (const paragraph of paragraphs) {
    if (current && current.length + paragraph.length > maxChars) {
      chunks.push(current);
      current = '';
    }
    current = current ? `${current}\n${paragraph}` : paragraph;
  }
  if (current) chunks.push(current);
  // Keep the heading with every chunk so a small piece still says what it is about.
  return (chunks.length ? chunks : ['']).map((c) => `${title ?? ''}\n${c}`.trim()).filter(Boolean);
}

export function loadDocuments(root) {
  const documents = [];
  for (const shop of readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    for (const file of readdirSync(join(root, shop.name)).filter((f) => f.endsWith('.md'))) {
      documents.push({ shop: shop.name, source: file, text: readFileSync(join(root, shop.name, file), 'utf8') });
    }
  }
  return documents;
}

const pointId = (value) => {
  const h = createHash('sha256').update(value).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

export function createRag({ embedder, store, minScore, limit = 4 }) {
  return {
    async ingest(documents) {
      const pieces = documents.flatMap((d) =>
        chunk(sanitizeDocument(d.text)).map((text, i) => ({ shop: d.shop, source: d.source, text, i }))
      );
      if (!pieces.length) return 0;
      const vectors = await embedder.embed(pieces.map((p) => p.text));
      await store.upsert(
        pieces.map((p, n) => ({
          id: pointId(`${p.shop}/${p.source}/${p.i}`),
          vector: vectors[n],
          payload: { shop: p.shop, source: p.source, text: p.text }
        }))
      );
      return pieces.length;
    },
    async search(shop, query) {
      const [vector] = await embedder.embed([query]);
      const hits = await store.search(vector, shop, limit);
      return hits.filter((h) => h.score >= minScore);
    }
  };
}
