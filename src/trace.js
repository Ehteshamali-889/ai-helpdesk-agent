// One trace per question: every guard, model call and tool call, with its time and cost.
export function createTrace(clock = Date.now) {
  const started = clock();
  const steps = [];
  const add = (step, since) => steps.push({ ...step, ms: clock() - since });

  return {
    steps,
    total: () => clock() - started,
    async time(type, work, describe = () => ({})) {
      const since = clock();
      try {
        const result = await work();
        add({ type, ...describe(result) }, since);
        return result;
      } catch (error) {
        add({ type, error: String(error.message).slice(0, 200) }, since);
        throw error;
      }
    },
    note: (type, detail = {}) => add({ type, ...detail }, clock()),
    // The same model router and tools, with each call written down.
    llm(llm) {
      return {
        chat: (request) =>
          this.time('model', () => llm.chat(request), (r) => ({
            model: r.model,
            tokens: r.promptTokens + r.completionTokens,
            cost: r.cost,
            asked: (r.message.tool_calls ?? []).map((c) => c.function.name)
          }))
      };
    },
    tools(tools) {
      return {
        definitions: tools.definitions,
        run: (name, args, ctx) =>
          this.time('tool', () => tools.run(name, args, ctx), (result) => ({
            name,
            // Policy text is long and already stored, so only the file names are kept.
            result: result.results ? { sources: result.results.map((h) => h.source) } : result
          }))
      };
    }
  };
}

export async function saveTrace(db, t) {
  const { rows } = await db.query(
    `INSERT INTO traces (shop, customer_id, question, answer, engine, model, tokens, cost, ms, steps)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [t.shop, t.customerId, t.question, t.answer, t.engine, t.model ?? null, t.tokens ?? 0, t.cost ?? 0, t.ms, JSON.stringify(t.steps)]
  );
  return rows[0].id;
}

export async function listTraces(db) {
  const { rows } = await db.query('SELECT * FROM traces ORDER BY id DESC LIMIT 50');
  return rows;
}

// A person can rate only their own answers.
export async function rateTrace(db, { id, customerId, rating }) {
  const { rows } = await db.query('UPDATE traces SET feedback=$3 WHERE id=$1 AND customer_id=$2 RETURNING id', [id, customerId, rating]);
  return Boolean(rows[0]);
}

// Answers marked unhelpful, shaped like the cases in eval/dataset.json. A person adds the expected checks.
export async function feedbackCases(db) {
  const { rows } = await db.query('SELECT id, shop, customer_id, question, answer FROM traces WHERE feedback = -1 ORDER BY id DESC LIMIT 100');
  return rows.map((r) => ({
    id: `feedback-${r.id}`,
    shop: r.shop,
    customerId: r.customer_id,
    question: r.question,
    badAnswer: r.answer,
    checks: {}
  }));
}
