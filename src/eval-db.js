// Evaluation needs the same starting data on every run, without touching your chats and approvals.
// So it uses its own database on the same PostgreSQL server and empties it first.
import pg from 'pg';

export const EVAL_DATABASE = 'helpdesk_eval';
const TABLES = 'customers, orders, messages, approvals, tickets, usage, events, emails, reports, vectors, sessions, meta, traces';

export async function prepareEvalDatabase(databaseUrl, Client = pg.Client) {
  const url = new URL(databaseUrl);
  url.pathname = `/${EVAL_DATABASE}`;

  const admin = new Client({ connectionString: databaseUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${EVAL_DATABASE}`);
  } catch (error) {
    if (error.code !== '42P04') throw error; // 42P04 = it already exists
  } finally {
    await admin.end();
  }

  const target = new Client({ connectionString: url.toString() });
  await target.connect();
  try {
    await target.query(`DROP TABLE IF EXISTS ${TABLES}`);
  } finally {
    await target.end();
  }
  return url.toString();
}
