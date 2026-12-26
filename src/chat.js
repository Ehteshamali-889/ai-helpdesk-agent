// One customer question, start to finish:
// input guard -> redact -> model guard -> cache -> agent -> output guard -> save -> trace.
import { runAgent } from './agent.js';
import { BudgetError, LlmUnavailableError } from './llm.js';
import { checkInput, checkOutput, redact, SAFE_ANSWER, sentenceGate } from './guards.js';
import { logEvent } from './db.js';
import { createShared } from './shared.js';
import { createTrace, saveTrace } from './trace.js';
import { PROMPT_VERSION, systemPrompt } from './prompts/v2.js';

const BLOCKED = {
  empty: 'Please type a question.',
  too_long: 'Your message is too long. Please shorten it.',
  injection: SAFE_ANSWER
};
export const BUSY = 'The assistant is busy right now. Please try again in a minute.';

export function createChat({
  db, llm, tools, cacheMs = 10 * 60_000, clock = Date.now,
  engine = { name: 'loop', run: runAgent }, guard, shared = createShared({ clock })
}) {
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

  return async function chat({ shop, customerId, sessionId, message }, { onStep, onToken, onReset } = {}) {
    const trace = createTrace(clock);
    let question = '';
    // Every outcome is written down, including refusals, so it can be inspected and rated.
    const finish = async (value) => ({
      ...value,
      traceId: await saveTrace(db, {
        shop, customerId, question, answer: value.answer, engine: engine.name,
        model: value.model, tokens: value.tokens, cost: value.cost, ms: trace.total(), steps: trace.steps
      })
    });
    const block = async (reason) => {
      await logEvent(db, 'blocked_input', reason);
      trace.note('input_guard', { blocked: reason });
      return finish(reply(BLOCKED[reason], { blocked: true }));
    };

    const input = checkInput(message);
    if (!input.ok) {
      question = redact(String(message ?? '').slice(0, 1000));
      return block(input.reason);
    }
    const text = redact(message.trim());
    question = text;
    if (guard && (await trace.time('model_guard', () => guard(text), (attack) => ({ attack })))) return block('injection');

    const session = `${shop}:${customerId}:${sessionId}`;
    const past = await history(session);

    // Only answers that came purely from public policy documents are ever cached.
    const cacheKey = `${PROMPT_VERSION}|${engine.name}|${shop}|${text.toLowerCase()}`;
    const hit = past.length ? null : await shared.get(cacheKey);
    if (hit) {
      await logEvent(db, 'cache_hit', shop);
      trace.note('cache_hit');
      return finish({ ...hit, cached: true, tokens: 0, cost: 0 });
    }

    const forbidden = await otherCustomers(customerId);
    const onText = onToken && sentenceGate({ forbidden, onToken, onReset });
    let run;
    try {
      run = await engine.run({
        llm: trace.llm(llm), tools: trace.tools(tools), ctx: { shop, customerId },
        system: systemPrompt(shop), history: past, userText: text, onStep, onText
      });
    } catch (error) {
      if (!(error instanceof LlmUnavailableError || error instanceof BudgetError)) throw error;
      await logEvent(db, 'llm_unavailable', error.message);
      return finish(reply(BUSY));
    }

    const output = checkOutput(run.answer, forbidden);
    if (!output.ok) await logEvent(db, 'blocked_output', shop);
    trace.note('output_guard', { passed: output.ok });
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
    if (!past.length && output.ok && policyOnly && run.sources.length) await shared.set(cacheKey, value, cacheMs);
    return finish(value);
  };
}
