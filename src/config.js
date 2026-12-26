// Every setting comes from environment variables, so the same code runs on a PC and on Cloud Run.
const num = (value, fallback) => (value === undefined || value === '' ? fallback : Number(value));

export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  // HELPDESK_GEMINI_KEY wins: some hosts, such as AI Studio, set GEMINI_API_KEY themselves.
  const geminiKey = (env.HELPDESK_GEMINI_KEY || env.GEMINI_API_KEY || '').trim();
  const providers = [
    {
      name: 'gemini',
      baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
      key: geminiKey,
      model: env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
      // Paid list price per 1M tokens, used only to estimate what traffic would cost.
      priceIn: num(env.GEMINI_PRICE_IN, 0.3),
      priceOut: num(env.GEMINI_PRICE_OUT, 2.5)
    },
    {
      name: 'groq',
      baseURL: 'https://api.groq.com/openai/v1',
      key: env.GROQ_API_KEY,
      model: env.GROQ_MODEL || 'openai/gpt-oss-20b',
      priceIn: num(env.GROQ_PRICE_IN, 0),
      priceOut: num(env.GROQ_PRICE_OUT, 0)
    },
    {
      name: 'openrouter',
      baseURL: 'https://openrouter.ai/api/v1',
      key: env.OPENROUTER_API_KEY,
      model: env.OPENROUTER_MODEL || 'openrouter/free',
      priceIn: num(env.OPENROUTER_PRICE_IN, 0),
      priceOut: num(env.OPENROUTER_PRICE_OUT, 0)
    }
  ].filter((p) => p.key);

  const embeddings = env.EMBEDDINGS || (geminiKey ? 'gemini' : 'hash');

  const config = {
    production,
    port: num(env.PORT, 3000),
    databaseUrl: env.DATABASE_URL || '',
    dataDir: env.PGLITE_DIR || './.data/pg',
    providers,
    llmTimeoutMs: num(env.LLM_TIMEOUT_MS, 20000),
    dailyTokenLimit: num(env.DAILY_TOKEN_LIMIT, 200000),
    embeddings,
    embeddingModel: env.EMBEDDING_MODEL || 'gemini-embedding-001',
    geminiKey,
    ragMinScore: num(env.RAG_MIN_SCORE, embeddings === 'gemini' ? 0.45 : 0.12),
    qdrantUrl: env.QDRANT_URL || '',
    qdrantKey: env.QDRANT_API_KEY || '',
    qdrantCollection: env.QDRANT_COLLECTION || 'ai-helpdesk-agent',
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    adminEmails: (env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
    adminKey: env.ADMIN_KEY || '',
    agentEngine: env.AGENT_ENGINE || 'loop',
    modelGuard: env.MODEL_GUARD === 'true',
    streamAnswers: env.STREAM_ANSWERS !== 'false',
    redisUrl: env.UPSTASH_REDIS_REST_URL || '',
    redisToken: env.UPSTASH_REDIS_REST_TOKEN || '',
    mail: { apiKey: env.BREVO_API_KEY || '', from: env.MAIL_FROM || '', fromName: env.MAIL_FROM_NAME || 'Support' },
    claudeSdk: {
      baseUrl: env.CLAUDE_SDK_BASE_URL || 'https://openrouter.ai/api',
      token: env.CLAUDE_SDK_TOKEN || env.OPENROUTER_API_KEY || '',
      model: env.CLAUDE_SDK_MODEL || 'openrouter/free'
    },
    ratePerMinute: num(env.RATE_PER_MINUTE, 20),
    workerIntervalMs: num(env.WORKER_INTERVAL_MS, production ? 0 : 3000)
  };

  if (!['loop', 'langgraph', 'claude-sdk'].includes(config.agentEngine)) {
    throw new Error('AGENT_ENGINE must be loop, langgraph or claude-sdk');
  }
  if (production && !config.databaseUrl) {
    throw new Error('DATABASE_URL is required in production (Cloud Run has no permanent disk)');
  }
  if (production) requireSignIn(config);
  return config;
}

// The running app uses real databases only. The in-process stand-ins (PGlite and the memory
// vector store) are for automated tests, which must run with no accounts and no network.
export function requireDatabases(config) {
  // DATABASE_URL holds the data and, unless QDRANT_URL is set, the vectors too (pgvector).
  if (!config.databaseUrl) throw new Error('Add DATABASE_URL to .env (see .env.example)');
  if (config.qdrantUrl && !config.qdrantKey) throw new Error('Add QDRANT_API_KEY to .env, or empty QDRANT_URL');
  return config;
}

// The web app has no anonymous access: without these two, nobody could sign in or manage it.
export function requireSignIn(config) {
  if (!config.googleClientId) throw new Error('Add GOOGLE_CLIENT_ID to .env (see .env.example)');
  if (!config.adminEmails.length) throw new Error('Add ADMIN_EMAILS to .env (your Google email)');
  return config;
}
