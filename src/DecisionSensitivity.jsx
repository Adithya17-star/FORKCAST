import React, { useState } from 'react';
import { rankingsAtWeight, sensitivityFor } from './decision-sensitivity.js';

const percent = (value) => Math.abs(value * 100) > 0 && Math.abs(value * 100) < .001
  ? '<0.001%' : `${Number((value * 100).toFixed(3))}%`;
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export default function DecisionSensitivity({ matrix }) {
  const [criterion, setCriterion] = useState('');
  const [probe, setProbe] = useState(null);
  const chosen = matrix.criteria.find(({ id }) => id === criterion)?.id ?? matrix.criteria[0]?.id;
  const results = matrix.criteria.map(({ id, label }) => ({ id, label, ...sensitivityFor(matrix, id) }));
  const current = results.find(({ id }) => id === chosen);
  const names = new Map(matrix.rows.map(({ id, title }) => [id, title]));
  const readable = (ranks) => ranks.map(({ rank, id }) => `${rank}. ${names.get(id)}`).join(' · ');
  const weight = probe ?? current?.initial ?? 0;

  return <section aria-labelledby="sensitivity-title">
    <div className="intelligence-heading"><div><h3 id="sensitivity-title">Sensitivity analysis</h3>
      <p>Vary one normalized weight from 0% to 100%. Other weights keep their current proportions. Comparisons use the same scores at each weight. Break-even points are ties, and rank stability describes these inputs only.</p></div></div>
    {!current ? <p className="intelligence-note">Add or restore comparable scores in the matrix to explore sensitivity.</p> : <>
      <label className="sensitivity-control">Criterion to vary
        <select className="text-input" value={chosen} onChange={(event) => { setCriterion(event.target.value); setProbe(null); }}>
          {results.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <details className="intelligence-details"><summary>Which criteria can change rankings?</summary><ul>
        {results.map((result) => <li key={result.id}><b>{result.label}</b> · {result.reason ? result.reason
          : `${result.thresholds.filter(({ weight: point }) => point > 0 && point < 1).length} interior break-even weights`}</li>)}
      </ul></details>
      {current.reason ? <p className="intelligence-note" role="status">{current.reason}</p> : <>
        <label className="sensitivity-control">Test weight
          <input type="range" min="0" max="100" step="1" value={Math.round(weight * 100)} onChange={(event) => setProbe(Number(event.target.value) / 100)} />
        </label>
        <p className="intelligence-note" role="status">Weight {percent(weight)} · matrix weight {percent(current.initial)}<br />
          {rankingsAtWeight(current.lines, weight).map(({ rank, id, total }) => `${rank}. ${names.get(id)} (${number.format(total)})`).join(' · ')}
        </p>
        <p>{current.intervals.length === 1 ? 'The ranking order is stable across the interior of the tested range.' : 'The ranking changes across the tested range.'}</p>
        <div className="sensitivity-strip" aria-hidden="true">{current.intervals.map(({ start, end }, index) =>
          <span key={start} style={{ flexGrow: end - start, opacity: index % 2 ? .55 : 1 }} />)}</div>
        <div className="intelligence-scroll" role="region" aria-label="Scrollable ranking intervals" tabIndex={0}>
          <table className="intelligence-table"><caption>Ranking inside each weight interval</caption>
            <thead><tr><th scope="col">Weight interval</th><th scope="col">Ranked strategies</th></tr></thead>
            <tbody>{current.intervals.map(({ start, end, ranks }) => <tr key={start}><th scope="row">{percent(start)} to {percent(end)}</th><td>{readable(ranks)}</td></tr>)}</tbody>
          </table>
        </div>
        {current.thresholds.length > 0 && <details className="intelligence-details" open><summary>Break-even weights</summary><ul>
          {current.thresholds.map(({ weight: point, pairs }) => <li key={point}>{percent(point)} · {pairs.map(([a, b]) => `${names.get(a)} ties ${names.get(b)}`).join(' · ')}</li>)}
        </ul></details>}
      </>}
    </>}
  </section>;
}
