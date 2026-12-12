import React, { useState } from 'react';
import { whatIfEvidence, whatIfResult } from './decision-what-if.js';
import { decisionCheckText, formatQuantity } from './decision-assessment.js';

const names = {
  starting_capital: 'Starting capital', monthly_fixed_expenses: 'Monthly fixed expenses',
  cash_receipts: 'Cash receipts', additional_expenses: 'Additional expenses', funding_received: 'Funding received',
  debt_proceeds: 'Debt proceeds', debt_repayments: 'Debt repayments', recognized_revenue: 'Recognized revenue',
};
const cashText = (row, unit) => row?.status === 'reconciled' ? formatQuantity(row.endingCash, unit)
  : `Unknown${row?.reason ? ` · ${row.reason}` : ''}`;

function NumberAssumption({ label, value, onChange, min = -1e12, max = 1e12, step = 'any' }) {
  return <label className="sensitivity-control">{label}
    <input className="text-input" type="number" min={min} max={max} step={step} value={value ?? ''} placeholder="Use recorded value"
      onChange={(event) => {
        const raw = event.target.value;
        const next = Number(raw);
        if (!raw && !event.target.validity.badInput) onChange(undefined);
        else if (next >= min && next <= max && (step === 'any' || Number.isInteger(next))) onChange(next);
      }} />
  </label>;
}

export default function DecisionWhatIf({ record, strategies, settings, onChange }) {
  const [strategyChoice, setStrategy] = useState('');
  const id = strategies.find(({ id }) => id === strategyChoice)?.id
    ?? strategies.find(({ id }) => id === record.report?.recommendedStrategyId)?.id ?? strategies[0]?.id ?? '';
  const [scenarioChoice, setScenario] = useState('realistic');
  const [unitChoice, setUnit] = useState('');
  const available = record.assessment?.strategies.find(({ strategyId }) => strategyId === id)?.scenarios ?? [];
  const scenario = available.some(({ type }) => type === scenarioChoice) ? scenarioChoice : 'revision';
  const evidence = whatIfEvidence(record, id, scenario);
  const unit = evidence?.units.includes(unitChoice) ? unitChoice : evidence?.units[0];
  const key = JSON.stringify([id, scenario, unit ?? null]);
  const input = settings[key] ?? {};
  const result = evidence ? whatIfResult(evidence, input, unit) : null;

  function change(field, value, fieldKey) {
    const next = { ...input };
    if (fieldKey === undefined) {
      if (value === undefined) delete next[field];
      else next[field] = value;
    } else {
      next[field] = { ...input[field] };
      if (value === undefined) delete next[field][fieldKey];
      else next[field][fieldKey] = value;
      if (!Object.keys(next[field]).length) delete next[field];
    }
    const scopes = { ...settings };
    if (Object.keys(next).length) scopes[key] = next;
    else delete scopes[key];
    onChange(scopes);
  }

  return <section aria-labelledby="what-if-title">
    <div className="intelligence-heading"><div><h3 id="what-if-title">What-if laboratory</h3>
      <p>Change recorded inputs for an exploratory calculation. Blank controls use recorded values where available. Each result describes the selected scope and the assumptions shown below.</p></div>
      <button className="button button-outline button-small" disabled={!Object.keys(settings).length} onClick={() => onChange({})}>Reset all what-if assumptions</button>
    </div>
    {!result || (!result.checks.length && !unit) ? <p className="intelligence-note">This decision has no structured requirements or cash-flow inputs to simulate. The original report is available for review.</p> : <>
      <div className="intelligence-weights">
        {strategies.length > 0 && <label className="sensitivity-control">Strategy<select className="text-input" value={id} onChange={(event) => setStrategy(event.target.value)}>
          {strategies.map(({ id: option, title }) => <option key={option} value={option}>{title}</option>)}
        </select></label>}
        {available.length > 0 && <label className="sensitivity-control">Evidence scope<select className="text-input" value={scenario} onChange={(event) => setScenario(event.target.value)}>
          <option value="revision">Revised strategy</option>{available.map(({ type }) => <option key={type} value={type}>{type}</option>)}
        </select></label>}
        {evidence.units.length > 1 && <label className="sensitivity-control">Cash-flow currency<select className="text-input" value={unit} onChange={(event) => setUnit(event.target.value)}>
          {evidence.units.map((currency) => <option key={currency}>{currency}</option>)}
        </select></label>}
      </div>
      {unit && <>
        <h4>Cash assumptions · {unit}</h4>
        <p className="intelligence-note">Cash receipts affect ending cash. Recognized revenue is tracked separately. Changing the horizon requires cumulative cash movements recorded or entered for the new month. Requirement dates remain as recorded.</p>
        <div className="intelligence-weights">
          <div className="intelligence-field"><NumberAssumption label="Decision horizon (months)" min={1} max={600} step="1" value={input.horizon} onChange={(value) => change('horizon', value)} />
            <small>Original {evidence.horizon ?? 'Unknown'} · Scenario {result.horizon ?? 'Unknown'}</small></div>
          {result.cashInputs.filter((row) => row.month || !row.metric).map(({ key: field, metric, month, original, value }) => <div className="intelligence-field" key={field}>
            <NumberAssumption label={`${names[metric ?? field]} (${unit}${month ? `, through month ${month}` : ''})`} min={0}
              value={input.cash?.[field]} onChange={(next) => change('cash', next, field)} />
            <small>Recorded for this scope {formatQuantity(original, unit)}</small><small>{Object.hasOwn(input.cash ?? {}, field) ? 'User assumption' : 'Current'} {formatQuantity(value, unit)}</small>
          </div>)}
        </div>
        <div className="intelligence-result" role="status">
          <b>Ending cash</b><dl><div><dt>Original ledger{result.originalMonth ? ` · month ${result.originalMonth}` : ''}</dt><dd>{cashText(result.originalCash, unit)}</dd></div>
            <div><dt>Hypothetical ledger{result.month ? ` · month ${result.month}` : ''}</dt><dd>{cashText(result.cash, unit)}</dd></div>
            <div><dt>Recognized revenue, separate</dt><dd>{formatQuantity(result.recognizedRevenue, unit)}</dd></div></dl>
          {!result.month && <p>Enter a horizon to set the month for cumulative movements.</p>}
        </div>
      </>}
      {result.checks.length > 0 && <div className="intelligence-scroll" tabIndex={0} role="region" aria-label="Scrollable what-if requirement comparisons">
        <table className="intelligence-table"><caption>Recorded and hypothetical requirement checks</caption>
          <thead><tr><th scope="col">Requirement</th><th scope="col">Original</th><th scope="col">Assumptions</th><th scope="col">Hypothetical result</th></tr></thead>
          <tbody>{result.checks.map(({ requirement, original, modified, originalDifference, difference, target, measurementKey, cashReserve, replaced }) =>
            <tr key={requirement.id}><th scope="row">{requirement.label}<small>{requirement.kind === 'hard' ? 'Hard constraint' : 'Objective'} · {requirement.scope === 'baseline' ? 'Supplied baseline' : 'Strategy'}{requirement.month ? ` · month ${requirement.month}` : ''}</small></th>
              <td>{requirement.operator} {formatQuantity(requirement.value, requirement.unit)}<small>{decisionCheckText(original, originalDifference, requirement.unit)}</small></td>
              <td><NumberAssumption label={`Target for ${requirement.label} (${requirement.unit})`} value={input.targets?.[requirement.id]} onChange={(value) => change('targets', value, requirement.id)} />
                {!cashReserve && <NumberAssumption label={`Measurement for ${requirement.label} (${requirement.unit})`} value={input.measurements?.[measurementKey]}
                  onChange={(value) => change('measurements', value, measurementKey)} />}</td>
              <td>{requirement.operator} {formatQuantity(target, requirement.unit)}<small data-status={modified.status}>{decisionCheckText(modified, difference, requirement.unit, modified !== original)}</small>
                {replaced && <small>User-entered measurement</small>}</td></tr>)}</tbody>
        </table>
      </div>}
      {record.assessment?.unmeasured.length > 0 && <p className="intelligence-note">Unmeasured requirements remain unknown. See the saved report for their wording.</p>}
    </>}
  </section>;
}
