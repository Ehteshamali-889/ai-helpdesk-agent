// Puts the pieces together. Tests pass fake fetch functions; real runs use the network.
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
import { createAuth, googleVerifier } from './auth.js';

export const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));

export async function createServices(config, { fetchImpl = fetch, sleep } = {}) {
  const db = await createDb(config);
  await migrate(db);
  await seed(db, JSON.parse(readFileSync(path('../data/seed.json'), 'utf8')));
  const llm = createLlm({
    providers: config.providers, db, timeoutMs: config.llmTimeoutMs,
    dailyTokenLimit: config.dailyTokenLimit, fetchImpl, sleep
  });
  const embedder = createEmbedder(config, fetchImpl, sleep);
  const store = createStore(config, db, fetchImpl);
  const rag = createRag({ embedder, store, minScore: config.ragMinScore });
  const tools = createTools({ db, rag });
  const chat = createChat({ db, llm, tools });
  const automation = createAutomation({ db, llm, rag });
  return { db, llm, rag, tools, chat, automation, vectorStore: store.name };
}

export const ingestDocuments = (rag) => rag.ingest(loadDocuments(path('../data')));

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

// Everything except listening on a port, so a serverless host can use the same app.
export async function createWebApp(config, { fetchImpl, log = console, verify } = {}) {
  const services = await createServices(config, { fetchImpl });
  // With Qdrant the documents are stored once by "npm run ingest"; otherwise they are (re)stored now.
  // A model outage or a rejected key must not stop the whole app: start anyway and say what failed.
  if (!config.qdrantUrl) {
    await ingestDocuments(services.rag).catch((error) => log.log(`Documents not refreshed: ${error.message}`));
  }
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
