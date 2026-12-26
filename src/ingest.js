import { loadConfig, requireDatabases } from './config.js';
import { createServices, ingestDocuments } from './bootstrap.js';

const { db, rag } = await createServices(requireDatabases(loadConfig()));
console.log(`Stored ${await ingestDocuments(rag)} chunks`);
await db.close();
