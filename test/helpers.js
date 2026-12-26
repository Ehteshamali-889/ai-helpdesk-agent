// A fake model and fake network, so tests are fast, free and always give the same result.
import { createDb, migrate, seed } from '../src/db.js';
import { readFileSync } from 'node:fs';

export const seedData = JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url), 'utf8'));

export async function testDb() {
  const db = await createDb({});
  await migrate(db);
  await seed(db, seedData);
  return db;
}

export const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export const say = (content) => ({ role: 'assistant', content });
export const call = (name, args, id = 'c1') => ({
  role: 'assistant', content: null,
  tool_calls: [{ id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } }]
});

// A fake llm object: give it replies (or errors, or functions) in order.
export function scriptedLlm(...replies) {
  const seen = [];
  return {
    seen,
    async chat(request) {
      seen.push(structuredClone(request));
      const next = replies.length > 1 ? replies.shift() : replies[0];
      if (next instanceof Error) throw next;
      const message = typeof next === 'function' ? next(request) : next;
      return { message, provider: 'fake', model: 'fake-1', promptTokens: 10, completionTokens: 5, cost: 0.001, ms: 3 };
    }
  };
}

export const completion = (message, extra = {}) =>
  json({ choices: [{ message }], usage: { prompt_tokens: 100, completion_tokens: 20 }, model: 'm-1', ...extra });
