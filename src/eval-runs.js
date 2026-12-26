// Evaluation results, saved by "npm run eval" and shown to admins on the AI quality page.
export async function saveEvalRun(db, { model, judgeModel = null, summary, rows }) {
  const failed = rows.filter((r) => !r.passed).map((r) => ({
    id: r.id,
    reason: r.error ? 'model unavailable' : Object.keys(r.checks).filter((k) => !r.checks[k]).join(', ')
  }));
  await db.query(
    'INSERT INTO eval_runs (model, judge_model, summary, failed) VALUES ($1,$2,$3,$4)',
    [model, judgeModel, JSON.stringify(summary), JSON.stringify(failed)]
  );
}

export async function listEvalRuns(db, limit = 20) {
  const { rows } = await db.query('SELECT * FROM eval_runs ORDER BY id DESC LIMIT $1', [limit]);
  return rows;
}
