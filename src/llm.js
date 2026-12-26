// The model router: try providers in order until one answers.
// All three providers speak the same "OpenAI compatible" HTTP format, so one function calls them all.

export class LlmUnavailableError extends Error {}
export class BudgetError extends Error {}

const SKIP_SIGNATURE = 'skip_thought_signature_validator';

// Gemini 3+ needs its "thought signature" back with each tool call; other providers reject unknown fields.
export function adaptMessages(messages, providerName) {
  return messages.map((message) => {
    if (!message.tool_calls) return message;
    return {
      role: message.role,
      content: message.content ?? '',
      tool_calls: message.tool_calls.map(({ id, type, function: fn, extra_content }) => {
        const call = { id, type, function: fn };
        if (providerName === 'gemini') {
          call.extra_content = extra_content ?? { google: { thought_signature: SKIP_SIGNATURE } };
        }
        return call;
      })
    };
  });
}

export const costOf = (provider, promptTokens, completionTokens) =>
  (promptTokens * provider.priceIn + completionTokens * provider.priceOut) / 1_000_000;

export function createLlm({ providers, db, timeoutMs, dailyTokenLimit, fetchImpl = fetch, sleep, clock = Date.now }) {
  const wait = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  async function record(row) {
    await db.query(
      `INSERT INTO usage (purpose, provider, model, prompt_tokens, completion_tokens, cost, ms, ok, error)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [row.purpose, row.provider, row.model, row.promptTokens, row.completionTokens, row.cost, row.ms, row.ok, row.error]
    );
  }

  async function tokensToday() {
    const { rows } = await db.query(
      `SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS total
       FROM usage WHERE created >= date_trunc('day', now())`
    );
    return Number(rows[0].total);
  }

  function request(provider, body) {
    return fetchImpl(`${provider.baseURL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.key}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
  }

  async function callProvider(provider, { messages, tools, temperature }) {
    const body = { model: provider.model, messages: adaptMessages(messages, provider.name), temperature };
    if (tools?.length) body.tools = tools;
    let response = await request(provider, body);
    // A short "too many requests" wait is worth one retry; a long one means move to the next provider.
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      if (seconds > 0 && seconds <= 5) {
        await wait(seconds * 1000);
        response = await request(provider, body);
      }
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const message = data.choices?.[0]?.message;
    if (!message || (!message.content && !message.tool_calls?.length)) throw new Error('Empty answer');
    return { message, usage: data.usage ?? {}, model: data.model ?? provider.model };
  }

  return {
    async chat({ messages, tools, temperature = 0.2, purpose = 'chat' }) {
      if (!providers.length) throw new LlmUnavailableError('No API key configured');
      if ((await tokensToday()) >= dailyTokenLimit) throw new BudgetError('Daily token limit reached');
      const failures = [];
      for (const provider of providers) {
        const started = clock();
        try {
          const result = await callProvider(provider, { messages, tools, temperature });
          const promptTokens = result.usage.prompt_tokens ?? 0;
          const completionTokens = result.usage.completion_tokens ?? 0;
          const ms = clock() - started;
          const cost = costOf(provider, promptTokens, completionTokens);
          await record({ purpose, provider: provider.name, model: result.model, promptTokens, completionTokens, cost, ms, ok: true, error: null });
          return { message: result.message, provider: provider.name, model: result.model, promptTokens, completionTokens, cost, ms };
        } catch (error) {
          failures.push(`${provider.name}: ${error.message}`);
          await record({ purpose, provider: provider.name, model: provider.model, promptTokens: 0, completionTokens: 0, cost: 0, ms: clock() - started, ok: false, error: error.message });
        }
      }
      throw new LlmUnavailableError(failures.join('; '));
    }
  };
}

// Models sometimes wrap JSON in ``` fences or add words around it.
export function parseJson(text) {
  const match = String(text ?? '').match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}
