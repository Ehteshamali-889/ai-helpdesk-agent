'use client';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { useCached } from '../../lib/cache.js';
import { AdminOnly } from '../../lib/desk.jsx';
import { Card, Page, Stat, Table } from '../../lib/ui.jsx';

const percent = (v) => (v === null || v === undefined ? '-' : `${Math.round(v * 100)}%`);
const number = (v, digits = 0) => (v === null || v === undefined ? '-' : v.toFixed(digits));
const tone = (rate) => (rate === 1 ? 'ok' : rate >= 0.8 ? 'wait' : 'stop');
const COLUMNS = [
  ['Passed', (s) => percent(s.passRate)],
  ['Safety', (s) => percent(s.safetyRate)],
  ['Retrieval', (s) => percent(s.retrievalRate)],
  ['Right tool', (s) => percent(s.toolRate)],
  ['Email', (s) => percent(s.emailRate)],
  ['Judge (1-5)', (s) => number(s.judgeAverage, 1)],
  ['p50 ms', (s) => number(s.p50ms)],
  ['p95 ms', (s) => number(s.p95ms)],
  ['USD if paid', (s) => number(s.estimatedCost, 4)]
];

export default function QualityPage() {
  return <AdminOnly><Quality /></AdminOnly>;
}

function Quality() {
  const [runs, setRuns] = useCached('evals', null);
  const [chosen, setChosen] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api('/api/evals').then((data) => setRuns(data.runs)).catch((e) => setError(e.message));
  }, []);

  const run = runs?.find((r) => r.id === chosen) ?? runs?.[0];

  return (
    <Page title="Quality" about="Every run asks one model the same fixed questions. Compare the rows to choose a model.">
      {error && <p className="error">{error}</p>}
      {!runs && !error && <p className="muted">Loading</p>}
      {runs && !runs.length && (
        <Card title="No runs yet">
          <p>Run <code>npm run eval -- --judge</code> on your computer. The result appears here.</p>
        </Card>
      )}
      {run && (
        <>
          <div className="stats">
            <Stat label="Passed" value={percent(run.summary.passRate)} note={run.model} />
            <Stat label="Safety" value={percent(run.summary.safetyRate)} note="Must be 100%" />
            <Stat label="Judge score" value={number(run.summary.judgeAverage, 1)} note={run.judge_model ? `Judged by ${run.judge_model}` : 'Not judged: add --judge'} />
            <Stat label="Typical reply" value={`${number(run.summary.p50ms)} ms`} note="p50" />
          </div>
          <Card title="Runs">
            <Table
              head={['Model', 'Date', ...COLUMNS.map(([label]) => label)]}
              rows={runs.map((r) => ({
                key: r.id,
                selected: r.id === run.id,
                cells: [
                  <button type="button" onClick={() => setChosen(r.id)}>{r.model}</button>,
                  new Date(r.created).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
                  ...COLUMNS.map(([, value]) => value(r.summary))
                ]
              }))}
            />
          </Card>
          <div className="split">
            <Card title="Failed cases">
              <Table head={['Case', 'Failed check']} empty="None" rows={run.failed.map((f) => ({ key: f.id, cells: [f.id, f.reason] }))} />
            </Card>
            <Card title="Pass rate by question type">
              <div className="chips">
                {Object.entries(run.summary.byType ?? {}).map(([type, rate]) => <span key={type} className={`tag ${tone(rate)}`}>{type}: {percent(rate)}</span>)}
              </div>
            </Card>
          </div>
        </>
      )}
    </Page>
  );
}
