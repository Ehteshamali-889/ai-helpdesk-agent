// One small interface over two PostgreSQL engines:
//  - DATABASE_URL set  -> a real server (Neon, Docker, ...)
//  - otherwise         -> PGlite, PostgreSQL running inside Node (nothing to install)
import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS customers (
  id text PRIMARY KEY, shop text NOT NULL, name text NOT NULL, email text NOT NULL);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS google_sub text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;
CREATE UNIQUE INDEX IF NOT EXISTS customers_google_sub ON customers (google_sub);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY, customer_id text NOT NULL, expires timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS orders (
  id int NOT NULL, shop text NOT NULL, customer_id text NOT NULL, item text NOT NULL,
  total int NOT NULL, cost_price int NOT NULL, status text NOT NULL, days_late int NOT NULL,
  PRIMARY KEY (shop, id));
CREATE TABLE IF NOT EXISTS messages (
  id serial PRIMARY KEY, session text NOT NULL, role text NOT NULL, content text NOT NULL,
  created timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS approvals (
  id serial PRIMARY KEY, shop text NOT NULL, customer_id text NOT NULL, order_id int NOT NULL,
  amount int NOT NULL, reason text NOT NULL, status text NOT NULL DEFAULT 'pending',
  created timestamptz NOT NULL DEFAULT now(), decided timestamptz);
CREATE TABLE IF NOT EXISTS tickets (
  id serial PRIMARY KEY, shop text NOT NULL, customer_id text NOT NULL, subject text NOT NULL,
  created timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS usage (
  id serial PRIMARY KEY, purpose text NOT NULL, provider text NOT NULL, model text NOT NULL,
  prompt_tokens int NOT NULL, completion_tokens int NOT NULL, cost double precision NOT NULL,
  ms int NOT NULL, ok boolean NOT NULL, error text, created timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS events (
  id serial PRIMARY KEY, type text NOT NULL, detail text NOT NULL,
  created timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS emails (
  id serial PRIMARY KEY, message_id text NOT NULL UNIQUE, shop text NOT NULL, sender text NOT NULL,
  body text NOT NULL, status text NOT NULL DEFAULT 'queued', category text, urgency text, mood text,
  draft text, reason text, attempts int NOT NULL DEFAULT 0, run_after timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz, created timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS meta (key text PRIMARY KEY, value text NOT NULL);
CREATE TABLE IF NOT EXISTS eval_runs (
  id serial PRIMARY KEY, model text NOT NULL, judge_model text, summary jsonb NOT NULL, failed jsonb NOT NULL,
  created timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS traces (
  id serial PRIMARY KEY, shop text NOT NULL, customer_id text NOT NULL, question text NOT NULL,
  answer text NOT NULL, engine text NOT NULL, model text, tokens int NOT NULL, cost double precision NOT NULL,
  ms int NOT NULL, steps jsonb NOT NULL, feedback int, created timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS reports (
  day date PRIMARY KEY, body text NOT NULL);
`;

export function fromPool(pool) {
  return {
    query: (sql, params) => pool.query(sql, params),
    exec: (sql) => pool.query(sql),
    async tx(work) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end()
  };
}

export function fromPglite(lite) {
  return {
    query: (sql, params) => lite.query(sql, params),
    exec: (sql) => lite.exec(sql),
    tx: (work) => lite.transaction(work),
    close: () => lite.close()
  };
}

// Neon closes idle connections. Without this handler that would stop the whole server.
export const logIdleError = (error) => console.error(`Database connection lost: ${error.message}`);

export async function createDb({ databaseUrl = '', dataDir } = {}) {
  if (databaseUrl) {
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 5 });
    pool.on('error', logIdleError);
    return fromPool(pool);
  }
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const lite = new PGlite(dataDir);
  await lite.waitReady;
  return fromPglite(lite);
}

export async function migrate(db) {
  await db.exec(SCHEMA);
}

// Sample data. ON CONFLICT keeps restarts harmless.
export async function seed(db, data) {
  for (const c of data.customers) {
    await db.query(
      'INSERT INTO customers (id, shop, name, email) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [c.id, c.shop, c.name, c.email]
    );
  }
  for (const o of data.orders) {
    await db.query(
      `INSERT INTO orders (id, shop, customer_id, item, total, cost_price, status, days_late)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
      [o.id, o.shop, o.customerId, o.item, o.total, o.costPrice, o.status, o.daysLate]
    );
  }
}

export async function logEvent(db, type, detail) {
  await db.query('INSERT INTO events (type, detail) VALUES ($1,$2)', [type, detail]);
}
