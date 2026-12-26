import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, requireDatabases } from '../src/config.js';
import { prepareEvalDatabase } from '../src/eval-db.js';
import { createDb, fromPool, logEvent, logIdleError, migrate, seed } from '../src/db.js';
import { seedData, testDb } from './helpers.js';

describe('config', () => {
  it('works with no settings: no providers, offline embeddings', () => {
    const config = loadConfig({});
    expect(config.providers).toEqual([]);
    expect(config.embeddings).toBe('hash');
    expect(config.ragMinScore).toBe(0.12);
    expect(config.workerIntervalMs).toBe(3000);
    expect(loadConfig().port).toBeTypeOf('number');
  });

  it('keeps providers that have a key, in fallback order, and reads overrides', () => {
    const own = loadConfig({ GEMINI_API_KEY: 'host', HELPDESK_GEMINI_KEY: ' mine ' });
    expect([own.geminiKey, own.providers[0].key, own.embeddings]).toEqual(['mine', 'mine', 'gemini']);
    const config = loadConfig({ OPENROUTER_API_KEY: 'o', GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q', PORT: '8080', GEMINI_MODEL: 'x', RATE_PER_MINUTE: '' });
    expect(config.providers.map((p) => p.name)).toEqual(['gemini', 'groq', 'openrouter']);
    expect(config.providers[0].model).toBe('x');
    expect(config.port).toBe(8080);
    expect(config.ratePerMinute).toBe(20);
    expect(config.embeddings).toBe('gemini');
    expect(config.ragMinScore).toBe(0.45);
  });

  it('refuses an unsafe production setup', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow('DATABASE_URL');
    const env = { NODE_ENV: 'production', DATABASE_URL: 'postgres://x' };
    expect(() => loadConfig(env)).toThrow('GOOGLE_CLIENT_ID');
    expect(() => loadConfig({ ...env, GOOGLE_CLIENT_ID: 'id' })).toThrow('ADMIN_EMAILS');
    const ok = loadConfig({ ...env, GOOGLE_CLIENT_ID: 'id', ADMIN_EMAILS: ' Boss@X.com , two@x.com ' });
    expect(ok.adminEmails).toEqual(['boss@x.com', 'two@x.com']);
    expect([ok.production, ok.workerIntervalMs]).toEqual([true, 0]);
  });
});

describe('database', () => {
  it('migrates and seeds twice without duplicates', async () => {
    const db = await testDb();
    await migrate(db);
    await seed(db, seedData);
    const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM orders');
    expect(rows[0].n).toBe(4);
    await logEvent(db, 't', 'd');
    await db.tx((tx) => tx.query(`INSERT INTO events (type, detail) VALUES ('a','b')`));
    expect((await db.query('SELECT COUNT(*)::int AS n FROM events')).rows[0].n).toBe(2);
    await db.close();
  });

  it('can keep data in a folder', async () => {
    const dataDir = join(mkdtempSync(join(tmpdir(), 'pg-')), 'nested', 'pg');
    const db = await createDb({ dataDir });
    await migrate(db);
    await db.close();
  });

  it('uses a connection pool for a real server', async () => {
    const db = await createDb({ databaseUrl: 'postgres://user:pass@127.0.0.1:1/none' });
    await db.close();
  });

  it('logs a dropped idle connection instead of crashing', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    logIdleError(new Error('terminated'));
    expect(log).toHaveBeenCalledWith('Database connection lost: terminated');
    log.mockRestore();
  });

  it('commits or rolls back a pool transaction and always releases the client', async () => {
    const log = [];
    const client = { query: async (sql) => log.push(sql), release: () => log.push('release') };
    const pool = { query: vi.fn(async () => ({ rows: [] })), connect: async () => client, end: vi.fn() };
    const db = fromPool(pool);
    await db.query('q', [1]);
    await db.exec('e');
    expect(await db.tx(async () => 7)).toBe(7);
    await expect(db.tx(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(log).toEqual(['BEGIN', 'COMMIT', 'release', 'BEGIN', 'ROLLBACK', 'release']);
    await db.close();
    expect(pool.end).toHaveBeenCalled();
  });
});

describe('real databases', () => {
  it('needs a database, and a key when Qdrant is used', () => {
    expect(() => requireDatabases(loadConfig({}))).toThrow('DATABASE_URL');
    expect(() => requireDatabases(loadConfig({ DATABASE_URL: 'postgres://x', QDRANT_URL: 'https://q' }))).toThrow('QDRANT_API_KEY');
    for (const env of [{}, { QDRANT_URL: 'https://q', QDRANT_API_KEY: 'k' }]) {
      const config = loadConfig({ DATABASE_URL: 'postgres://x', ...env });
      expect(requireDatabases(config)).toBe(config);
    }
  });

  const fakeClient = (failure, log) => class {
    constructor({ connectionString }) { this.url = connectionString; }
    async connect() {}
    async end() {}
    async query(sql) {
      log.push([this.url, sql]);
      if (failure && sql.startsWith('CREATE')) throw failure;
    }
  };

  it('prepares a separate, emptied database for evaluation', async () => {
    const main = 'postgres://u:p@host/neondb?sslmode=require';
    for (const failure of [null, Object.assign(new Error('exists'), { code: '42P04' })]) {
      const log = [];
      const url = await prepareEvalDatabase(main, fakeClient(failure, log));
      expect(url).toBe('postgres://u:p@host/helpdesk_eval?sslmode=require');
      const drop = log.find(([, sql]) => sql.startsWith('DROP'));
      expect(drop[0]).toBe(url);
    }
  });

  it('stops when the evaluation database cannot be created', async () => {
    const denied = Object.assign(new Error('permission denied'), { code: '42501' });
    await expect(prepareEvalDatabase('postgres://u:p@host/neondb', fakeClient(denied, []))).rejects.toThrow('permission denied');
  });
});
