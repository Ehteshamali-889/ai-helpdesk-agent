// Performance, cost and safety numbers, straight from what was logged.
export function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, rank))];
}

export async function getStats(db) {
  const { rows } = await db.query('SELECT provider, ok, prompt_tokens, completion_tokens, cost, ms FROM usage');
  const providers = {};
  for (const row of rows) {
    const p = (providers[row.provider] ??= { calls: 0, failures: 0, tokens: 0, cost: 0, times: [] });
    p.calls += 1;
    if (!row.ok) p.failures += 1;
    else p.times.push(row.ms);
    p.tokens += row.prompt_tokens + row.completion_tokens;
    p.cost += Number(row.cost);
  }
  const events = await db.query('SELECT type, COUNT(*)::int AS count FROM events GROUP BY type');
  return {
    providers: Object.entries(providers).map(([name, { times, ...p }]) => ({
      name, ...p, p50ms: percentile(times, 50), p95ms: percentile(times, 95)
    })),
    events: Object.fromEntries(events.rows.map((r) => [r.type, r.count]))
  };
}
