// npm run eval            behaviour, safety, retrieval, speed, cost
// EVAL_JUDGE=1 npm run eval   also score answers with a judge model (uses more quota)
import { readFileSync } from 'node:fs';
import { loadConfig, requireDatabases } from '../src/config.js';
import { prepareEvalDatabase } from '../src/eval-db.js';
import { createServices, ingestDocuments, path } from '../src/bootstrap.js';
import { PROMPT_VERSION } from '../src/prompts/v2.js';
import { runEvaluation } from './evaluate.js';

const config = requireDatabases(loadConfig());
if (!config.providers.length) throw new Error('Add at least one API key to .env first');
// Real databases, kept apart from the app's data: a separate PostgreSQL database and Qdrant collection.
const services = await createServices({
  ...config,
  databaseUrl: await prepareEvalDatabase(config.databaseUrl),
  qdrantCollection: `${config.qdrantCollection}_eval`
});
console.log('Preparing documents and checking retrieval, then running each case...');
await ingestDocuments(services.rag);
const delay = Number(process.env.EVAL_DELAY_MS ?? 5000);
const dataset = JSON.parse(readFileSync(path('../eval/dataset.json'), 'utf8'));
const total = dataset.chat.length + dataset.emails.length;
let done = 0;
const { summary, report } = await runEvaluation({
  services,
  dataset,
  outDir: path('../eval/results'),
  meta: { when: new Date().toISOString(), models: config.providers.map((p) => p.model).join(', '), prompt: PROMPT_VERSION, embeddings: config.embeddings },
  judge: process.env.EVAL_JUDGE === '1',
  // Called after every case: show progress, then wait so free tier limits are not hit.
  pause: () => {
    console.log(`Case ${++done}/${total} done`);
    return new Promise((resolve) => setTimeout(resolve, delay));
  }
});
console.log(report);
await services.db.close();
process.exit(summary.gatePassed ? 0 : 1);
