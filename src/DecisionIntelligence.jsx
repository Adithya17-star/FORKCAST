import React, { useMemo, useState } from 'react';
import { feasibilityText, matrixEvidence, weightedMatrix } from './decision-matrix.js';
import DecisionSensitivity from './DecisionSensitivity.jsx';
import DecisionWhatIf from './DecisionWhatIf.jsx';
import DecisionComparison from './DecisionComparison.jsx';
import { strategyName } from './api.js';
import { explorationHasChanges, explorationRunKey, freshExploration, loadExploration, saveExploration } from './exploration-storage.js';
import './decision-intelligence.css';

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const scoreText = (value) => value === null ? 'Unavailable' : number.format(value);
const provenance = { model: 'Model-assessed', objective: 'Recorded objective check', user: 'User-entered' };
const defaults = freshExploration().priorities;
const sections = [
  ['overview', 'Overview', 'Review the saved recommendation and choose an exploratory tool.'],
  ['comparison', 'Comparison', 'Compare strategy evidence, requirements and scenario outcomes.'],
  ['matrix', 'Decision matrix', 'Change criterion importance and rank strategies by preference.'],
  ['sensitivity', 'Sensitivity', 'See where those rankings change as one criterion gains weight.'],
  ['what-if', 'What-if', 'Test assumptions against the recorded requirements.'],
];

export default function DecisionIntelligence({ record, onReport, onEvidence }) {
  const evidence = useMemo(() => matrixEvidence(record), [record]);
  const key = explorationRunKey(record);
  const [storage] = useState(() => {
    try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
  });
  const [exploration, setExploration] = useState(() => loadExploration(storage, key));
  const [saveStatus, setSaveStatus] = useState(null);
  const [panel, setPanel] = useState('overview');
  const { priorities, assumptions } = exploration;
  const result = weightedMatrix(evidence, priorities);
  const recommended = evidence.strategies.find(({ id }) => id === evidence.recommendedId);

  function update(next) {
    setExploration(next);
    setSaveStatus(saveExploration(storage, key, next) ? (explorationHasChanges(next) ? 'Saved in this browser.' : 'Exploratory settings reset.')
      : 'This browser could not save the settings. Changes are available in this view.');
  }

  return <section className="intelligence-workspace" aria-labelledby="intelligence-title">
    <header className="intelligence-heading">
      <div><h2 id="intelligence-title">Decision intelligence</h2>
        <p>Explore priorities and assumptions alongside the saved decision. Settings are saved separately in this browser.</p>
        {saveStatus && <small className="intelligence-note" role="status">{saveStatus}</small>}</div>
      {explorationHasChanges(exploration) && <button className="button button-outline button-small" onClick={() => update(freshExploration())}>Reset all exploratory settings</button>}
    </header>
    <nav className="intelligence-navigation" aria-label="Decision intelligence views">
      {sections.map(([key, name]) => <button className="button button-outline" key={key} aria-pressed={key === panel} onClick={() => setPanel(key)}>{name}</button>)}
      <button className="button button-outline" onClick={onEvidence}>Original evidence</button>
      <button className="button button-outline" onClick={onReport}>Final report</button>
    </nav>
    {panel === 'overview' && <section aria-labelledby="explore-title">
      <div className="intelligence-heading"><div><h3 id="explore-title">Start with the saved decision</h3>
        <p>Original Judge recommendation · <strong>{record.assessment?.recommendation?.status === 'insufficient' ? 'No strategy selected' : evidence.recommendedId ? strategyName(record, evidence.recommendedId) : 'Unrecorded'}</strong></p></div></div>
      {record.assessment?.recommendation?.status === 'conditional' && <p>Conditional recommendation</p>}
      {record.report?.recommendation && <p>{record.report.recommendation}</p>}
      {recommended && <p data-status={recommended.feasibility}>{feasibilityText[recommended.feasibility]}</p>}
      <div className="intelligence-overview-links">{sections.slice(1).map(([key, name, description]) =>
        <button className="button button-outline" key={key} onClick={() => setPanel(key)}><b>{name}</b><span>{description}</span></button>)}</div>
    </section>}
    {panel === 'matrix' && <Matrix result={result} priorities={priorities} setPriorities={(next) => update({ ...exploration, priorities: next })} />}
    {panel === 'sensitivity' && <DecisionSensitivity matrix={result} />}
    {panel === 'what-if' && <DecisionWhatIf record={record} strategies={evidence.strategies} settings={assumptions} onChange={(next) => update({ ...exploration, assumptions: next })} />}
    {panel === 'comparison' && <DecisionComparison record={record} matrix={result} adjusted={Boolean(Object.keys(priorities.weights).length || priorities.criteria.length)} />}
  </section>;
}

export function Matrix({ result, priorities, setPriorities }) {
  const { rows, criteria, normalized } = result;
  const [label, setLabel] = useState('');
  const nextId = () => `user:${crypto.randomUUID()}`;
  function addCriterion(event) {
    event.preventDefault();
    if (!label.trim() || priorities.criteria.length >= 8) return;
    setPriorities({ ...priorities, criteria: [...priorities.criteria, { id: nextId(), label: label.trim() }] });
    setLabel('');
  }

  function setScore(criterionId, strategyId, raw) {
    const value = raw === '' ? null : Number(raw);
    if (value !== null && !(value >= 0 && value <= 100)) return;
    setPriorities({ ...priorities, scores: { ...priorities.scores,
      [criterionId]: { ...priorities.scores[criterionId], [strategyId]: value } } });
  }

  function removeCriterion(id) {
    const weights = { ...priorities.weights };
    const scores = { ...priorities.scores };
    delete weights[id];
    delete scores[id];
    setPriorities({ ...priorities, weights, scores, criteria: priorities.criteria.filter((item) => item.id !== id) });
  }

  return <section aria-labelledby="matrix-title">
    <div className="intelligence-heading"><div><h3 id="matrix-title">Weighted decision matrix</h3>
      <p>Set importance from 0 to 100. We divide each importance by the sum, multiply each score by its weight, then sum those contributions. Recorded objectives use 100 for satisfied and 0 for a shortfall.</p></div>
      <button className="button button-outline button-small" onClick={() => setPriorities(defaults)}>Reset priorities and scores</button>
    </div>
    {!rows.length ? <p className="intelligence-note">This decision has no recorded strategies to compare.</p> : <>
      <p className="intelligence-note" role="status">{!criteria.length ? 'This decision has no recorded scores. Add a criterion and enter your own scores to compare strategies.'
        : !normalized ? 'All weights are zero. Give at least one criterion positive importance to rank strategies.'
          : rows.some(({ rank }) => rank === null) ? 'Strategies missing a score for a positively weighted criterion have no weighted rank.'
            : 'Weighted ranks reflect preference. Hard constraint status comes from the saved assessment.'}</p>
      {criteria.length > 0 && <>
        <div className="intelligence-weights">{criteria.map((criterion, index) => <div className="intelligence-field" key={criterion.id}>
          <label><span>{criterion.label} importance</span>
            <input className="text-input" type="number" min="0" max="100" step="any" value={priorities.weights[criterion.id] ?? criterion.weight}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (value >= 0 && value <= 100) setPriorities({ ...priorities, weights: { ...priorities.weights, [criterion.id]: value } });
              }} /></label>
          <small>{normalized ? `${number.format(normalized[index] * 100)}% normalized` : 'No normalized weight'}</small>
          {criterion.type === 'user' && <button type="button" className="text-button" onClick={() => removeCriterion(criterion.id)}>Remove {criterion.label}</button>}
        </div>)}</div>
        <div className="intelligence-scroll" tabIndex={0} role="region" aria-label="Scrollable weighted scores">
          <table className="intelligence-table"><caption>Weighted scores and recorded hard constraint status</caption>
            <thead><tr><th scope="col">Strategy</th>{criteria.map(({ id, label: name }) => <th scope="col" key={id}>{name}</th>)}<th scope="col">Weighted total</th><th scope="col">Preference rank</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.id}><th scope="row">{row.title}<small data-status={row.feasibility}>{feasibilityText[row.feasibility]}</small></th>
              {row.cells.map((cell, index) => {
                const criterion = criteria[index];
                return <td key={criterion.id}>{criterion.type === 'user' ? <input className="text-input" type="number" min="0" max="100" step="any"
                  aria-label={`${criterion.label} score for ${row.title}`} value={priorities.scores[criterion.id]?.[row.id] ?? ''} placeholder="No score"
                  onChange={(event) => setScore(criterion.id, row.id, event.target.value)} /> : scoreText(cell.score)}
                  <small>{provenance[cell.source] ?? 'No recorded score'}</small><small>Contribution {scoreText(cell.contribution)}</small></td>;
              })}
              <td>{scoreText(row.total)}</td><td>{row.rank ?? 'Unranked'}</td></tr>)}</tbody>
          </table>
        </div>
      </>}
      <form className="intelligence-add" onSubmit={addCriterion}>
        <label>Custom criterion name<input className="text-input" required maxLength={60} value={label} onChange={(event) => setLabel(event.target.value)} /></label>
        <button className="button button-outline button-small" disabled={!label.trim() || priorities.criteria.length >= 8}>Add criterion</button>
      </form>
    </>}
  </section>;
}
