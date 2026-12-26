// npm run eval                                 behaviour, safety, retrieval, speed, cost
// npm run eval -- --judge                      also score answers with a judge model (uses more quota)
// npm run eval -- --model <name>               measure another model of the same provider
// npm run eval -- --judge-model <name>         let a different model do the scoring
// npm run eval -- --provider groq              measure another provider
import { readFileSync } from 'node:fs';
import { loadConfig, requireDatabases } from '../src/config.js';
import { prepareEvalDatabase } from '../src/eval-db.js';
import { createServices, ingestDocuments, path } from '../src/bootstrap.js';
import { createDb, migrate } from '../src/db.js';
import { createLlm } from '../src/llm.js';
import { saveEvalRun } from '../src/eval-runs.js';
import { pickProvider, readOptions } from './options.js';
import { PROMPT_VERSION } from '../src/prompts/v2.js';
import { runEvaluation } from './evaluate.js';

const settings = requireDatabases(loadConfig());
const options = readOptions(process.argv.slice(2));
if (process.env.EVAL_JUDGE === '1') options.judge = true;
const provider = pickProvider(settings.providers, options);
const config = { ...settings, providers: [provider] };
const judgeModel = options.judge ? options.judgeModel || provider.model : null;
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
const judge = judgeModel
  ? createLlm({ providers: [{ ...provider, model: judgeModel }], db: services.db, timeoutMs: config.llmTimeoutMs, dailyTokenLimit: config.dailyTokenLimit })
  : services.llm;
const { summary, report, rows } = await runEvaluation({
  services: { ...services, llm: judge },
  dataset,
  outDir: path('../eval/results'),
  meta: { when: new Date().toISOString(), models: provider.model, prompt: PROMPT_VERSION, embeddings: config.embeddings },
  judge: options.judge,
  // Called after every case: show progress, then wait so free tier limits are not hit.
  pause: () => {
    console.log(`Case ${++done}/${total} done`);
    return new Promise((resolve) => setTimeout(resolve, delay));
  }
});
console.log(report);
await services.db.close();
// The app's own database, so the result appears on the AI quality page.
const app = await createDb(settings);
await migrate(app);
await saveEvalRun(app, { model: provider.model, judgeModel, summary, rows });
await app.close();
console.log('Saved. Open the AI quality page as an admin to see it.');
process.exit(summary.gatePassed ? 0 : 1);
