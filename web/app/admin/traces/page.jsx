'use client';
import { DeskPage } from '../../../lib/desk.jsx';
import { Card, Table, words } from '../../../lib/ui.jsx';

const RATING = { 1: 'Helpful', [-1]: 'Not helpful' };

// Everything a step recorded, apart from its name and time.
const detail = ({ type, ms, ...rest }) => (Object.keys(rest).length ? JSON.stringify(rest) : '');

export default function TracesPage() {
  return (
    <DeskPage
      title="Traces"
      about="Each question with every step, its time and cost."
      needs={['traces']}
      actions={() => <a className="button" href="/api/feedback/cases" download="feedback-cases.json">Download test cases</a>}
    >
      {({ traces }) => (
        <Card>
          <Table
            head={['Question', 'Engine', 'Time', 'Tokens', 'Cost', 'Rating']}
            empty="No questions yet"
            rows={traces.map((t) => ({
              key: t.id,
              cells: [
                <details>
                  <summary>{t.question || '(empty)'}</summary>
                  <p>{t.answer}</p>
                  <ol className="steps">
                    {t.steps.map((s, i) => <li key={i}><strong>{words(s.type)}</strong> {s.ms} ms <code>{detail(s)}</code></li>)}
                  </ol>
                </details>,
                t.engine, `${(t.ms / 1000).toFixed(1)} s`, t.tokens, `$${t.cost.toFixed(5)}`, RATING[t.feedback] ?? 'Not rated'
              ]
            }))}
          />
        </Card>
      )}
    </DeskPage>
  );
}
