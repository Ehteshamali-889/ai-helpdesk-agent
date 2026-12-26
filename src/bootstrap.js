// Puts the pieces together. Tests pass fake fetch functions; real runs use the network.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDb, migrate, seed } from './db.js';
import { createLlm } from './llm.js';
import { createEmbedder } from './embeddings.js';
import { createStore } from './vector.js';
import { createRag, loadDocuments } from './rag.js';
import { createTools } from './tools.js';
import { createChat } from './chat.js';
import { createAutomation } from './automation.js';
import { createApp } from './app.js';
import { createEngine } from './engines/index.js';
import { createShared } from './shared.js';
import { createMailer } from './mail.js';
import { createModelGuard } from './guards.js';
import { parseJson } from './llm.js';
import { logEvent } from './db.js';
import { createAuth, googleVerifier } from './auth.js';

export const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));

const sampleData = () => JSON.parse(readFileSync(path('../data/seed.json'), 'utf8'));

export async function createServices(config, { fetchImpl = fetch, sleep, deferSetup = false } = {}) {
  const db = await createDb(config);
  await migrate(db);
  const llm = createLlm({
    providers: config.providers, db, timeoutMs: config.llmTimeoutMs,
    dailyTokenLimit: config.dailyTokenLimit, fetchImpl, sleep
  });
  const embedder = createEmbedder(config, fetchImpl, sleep);
  const store = createStore(config, db, fetchImpl);
  const rag = createRag({ embedder, store, minScore: config.ragMinScore });
  const tools = createTools({ db, rag });
  const shared = createShared({ url: config.redisUrl, token: config.redisToken, fetchImpl });
  const guard = config.modelGuard
    ? createModelGuard({ llm, parseJson, onUnavailable: (reason) => logEvent(db, 'guard_unavailable', reason.slice(0, 200)) })
    : undefined;
  const chat = createChat({ db, llm, tools, engine: createEngine(config), guard, shared });
  const automation = createAutomation({ db, llm, rag, guard, mailer: createMailer({ ...config.mail, fetchImpl }) });
  if (!deferSetup) await seed(db, sampleData());
  return { db, llm, rag, tools, chat, automation, shared, vectorStore: store.name };
}

export const ingestDocuments = (rag) => rag.ingest(loadDocuments(path('../data')));

// Sample data and document vectors are stored in the database, so a new instance only needs one query
// to see that nothing changed. This is what keeps a sleeping serverless app quick to wake.
export async function setUpOnce({ db, rag }, config) {
  const seedData = sampleData();
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([seedData, loadDocuments(path('../data')), config.embeddings]))
    .digest('hex');
  const { rows } = await db.query(`SELECT value FROM meta WHERE key='setup'`);
  if (rows[0]?.value === fingerprint) return false;
  await seed(db, seedData);
  await ingestDocuments(rag);
  await db.query(`INSERT INTO meta (key, value) VALUES ('setup', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [fingerprint]);
  return true;
}

// The local worker: process queued emails every few seconds. A slow run never overlaps the next one.
export function startWorker(automation, intervalMs, log = console) {
  if (!intervalMs) return () => {};
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await automation.tick();
    } catch (error) {
      log.error(`Worker: ${error.message}`);
    } finally {
      busy = false;
    }
  }, intervalMs);
  return () => clearInterval(timer);
}

// Only a database that keeps the vectors can skip the set-up next time.
export const keepsVectors = (config) => Boolean(config.databaseUrl) && !config.qdrantUrl;

// With Qdrant the documents are stored once by "npm run ingest"; otherwise they are (re)stored here.
// A model outage or a rejected key must not stop the whole app: start anyway and say what failed.
export async function prepareData(services, config, log) {
  const failed = (error) => log.log(`Documents not refreshed: ${error.message}`);
  if (keepsVectors(config)) await setUpOnce(services, config).catch(failed);
  else if (!config.qdrantUrl) await ingestDocuments(services.rag).catch(failed);
}

// Everything except listening on a port, so a serverless host can use the same app.
export async function createWebApp(config, { fetchImpl, log = console, verify } = {}) {
  const services = await createServices(config, { fetchImpl, deferSetup: keepsVectors(config) });
  await prepareData(services, config, log);
  const auth = createAuth({ db: services.db, adminEmails: config.adminEmails, verify: verify ?? googleVerifier(config.googleClientId) });
  const app = createApp({ ...services, auth, config, webDir: path('../web/out') });
  return { services, app };
}

export async function startServer(config, { fetchImpl, log = console, verify } = {}) {
  const { services, app } = await createWebApp(config, { fetchImpl, log, verify });
  const server = app.listen(config.port);
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  const stopWorker = startWorker(services.automation, config.workerIntervalMs, log);
  log.log(`AI Helpdesk Agent on http://localhost:${server.address().port} | models: ${config.providers.map((p) => p.name).join(', ') || 'NONE (add a key to .env)'} | embeddings: ${config.embeddings} | vectors: ${services.vectorStore}`);
  return {
    ...services,
    server,
    async stop() {
      stopWorker();
      await new Promise((resolve) => server.close(resolve));
      await services.db.close();
    }
  };
}
