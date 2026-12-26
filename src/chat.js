// One customer question, start to finish:
// input guard -> redact -> cache -> agent -> output guard -> save.
import { runAgent } from './agent.js';
import { BudgetError, LlmUnavailableError } from './llm.js';
import { checkInput, checkOutput, redact, SAFE_ANSWER } from './guards.js';
import { logEvent } from './db.js';
import { PROMPT_VERSION, systemPrompt } from './prompts/v2.js';

const BLOCKED = {
  empty: 'Please type a question.',
  too_long: 'Your message is too long. Please shorten it.',
  injection: SAFE_ANSWER
};
export const BUSY = 'The assistant is busy right now. Please try again in a minute.';

export function createChat({ db, llm, tools, cacheMs = 10 * 60_000, clock = Date.now }) {
  const cache = new Map();

  async function otherCustomers(customerId) {
    // Emails only: display names are chosen by the user and may be everyday words.
    const { rows } = await db.query('SELECT email FROM customers WHERE id <> $1', [customerId]);
    return rows.map((r) => r.email);
  }

  async function history(session) {
    const { rows } = await db.query(
      'SELECT role, content FROM (SELECT * FROM messages WHERE session=$1 ORDER BY id DESC LIMIT 6) m ORDER BY id',
      [session]
    );
    return rows.map(({ role, content }) => ({ role, content }));
  }

  const save = (session, role, content) =>
    db.query('INSERT INTO messages (session, role, content) VALUES ($1,$2,$3)', [session, role, content]);

  const reply = (answer, extra = {}) => ({
    answer, sources: [], tools: [], blocked: false, cached: false, approvalId: null, ...extra
  });

  return async function chat({ shop, customerId, sessionId, message }, { onStep } = {}) {
    const input = checkInput(message);
    if (!input.ok) {
      await logEvent(db, 'blocked_input', input.reason);
      return reply(BLOCKED[input.reason], { blocked: true });
    }
    const text = redact(message.trim());
    const session = `${shop}:${customerId}:${sessionId}`;
    const past = await history(session);

    // Only answers that came purely from public policy documents are ever cached.
    const cacheKey = `${PROMPT_VERSION}|${shop}|${text.toLowerCase()}`;
    const hit = cache.get(cacheKey);
    if (!past.length && hit && clock() - hit.at < cacheMs) {
      await logEvent(db, 'cache_hit', shop);
      return { ...hit.value, cached: true };
    }

    let run;
    try {
      run = await runAgent({ llm, tools, ctx: { shop, customerId }, system: systemPrompt(shop), history: past, userText: text, onStep });
    } catch (error) {
      if (!(error instanceof LlmUnavailableError || error instanceof BudgetError)) throw error;
      await logEvent(db, 'llm_unavailable', error.message);
      return reply(BUSY);
    }

    const output = checkOutput(run.answer, await otherCustomers(customerId));
    if (!output.ok) await logEvent(db, 'blocked_output', shop);
    await save(session, 'user', text);
    await save(session, 'assistant', output.text);

    const value = reply(output.text, {
      sources: output.ok ? run.sources : [],
      tools: run.used.map((u) => u.name),
      blocked: !output.ok,
      approvalId: run.approvalId,
      provider: run.provider,
      model: run.model,
      tokens: run.tokens,
      cost: run.cost,
      steps: run.steps
    });
    const policyOnly = run.used.length > 0 && run.used.every((u) => u.name === 'search_policies');
    if (!past.length && output.ok && policyOnly && run.sources.length) cache.set(cacheKey, { at: clock(), value });
    return value;
  };
}
