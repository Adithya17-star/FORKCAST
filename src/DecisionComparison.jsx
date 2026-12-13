import React from 'react';
import { analysisViewData, scenarioEvidence, scenarioText, strategyName } from './api.js';
import { AssessmentList } from './DecisionAssessment.jsx';
import { visibleAgentItems } from './decision-assessment.js';
import { feasibilityText } from './decision-matrix.js';

const types = ['optimistic', 'realistic', 'pessimistic'];

function EvidenceList({ items, empty = 'Unrecorded.' }) {
  return items.length ? <AssessmentList items={items} /> : <small>{empty}</small>;
}

function ScenarioCell({ record, analysis, type, option }) {
  const outcome = analysis.scenarios.find((scenario) => scenario.type === type)?.strategyOutcomes?.find(({ strategyId }) => strategyId === option.id);
  const checks = option.assessment?.scenarios.find((entry) => entry.type === type);
  if (!outcome && !checks) return <small>No strategy-linked scenario recorded.</small>;
  if (outcome?.evidenceStatus === 'unavailable') return <p>{scenarioText(outcome)}</p>;
  return <>
    {outcome && <p>{scenarioText(outcome)}</p>}
    {checks && <AssessmentList items={[...checks.checks, ...checks.cashFlows, ...checks.reconciliations, ...checks.evidenceNotes]} />}
    {outcome && <details className="intelligence-details"><summary>Assumptions, risks and warnings</summary>
      <EvidenceList items={[
        ...visibleAgentItems(outcome.assumptions).map((text) => `Assumption · ${text}`),
        ...visibleAgentItems(outcome.earlyWarnings).map((text) => `Early warning · ${text}`),
        ...scenarioEvidence(record, outcome),
      ]} />
    </details>}
  </>;
}

export default function DecisionComparison({ record, matrix, adjusted }) {
  const analysis = analysisViewData(record);
  const view = analysis.assessment;
  const recommended = record.report.recommendedStrategyId;
  const original = [...(analysis.analystScoreReview?.ranking ?? analysis.comparativeScores)].sort((a, b) => b.score - a.score);
  const evaluations = record.stages?.analyst?.output?.evaluations ?? [];
  const challenges = record.stages?.devilsAdvocate?.output?.challenges ?? [];
  const options = matrix.rows.map((row) => {
    const { id } = row;
    const score = original.find((entry) => entry.strategyId === id);
    const assessment = view?.strategies.find((entry) => entry.id === id);
    return { ...row, assessment, score: score?.score,
      originalRank: score?.rank ?? (score ? original.findIndex((entry) => entry.score === score.score) + 1 : null),
      evaluation: evaluations.find((entry) => entry.strategyId === id),
      details: analysis.revisedStrategies.find((item) => item.id === id) ?? analysis.originalStrategies.find((item) => item.id === id),
      challenges: [
        ...(assessment?.challenges.filter(({ status }) => status !== 'resolved') ?? []),
        ...challenges.filter(({ strategyId, challengeId }) => strategyId === id &&
          !record.assessment?.challenges?.some((entry) => challengeId && entry.challengeId === challengeId && entry.status === 'resolved'))
          .map(({ weakness }) => weakness).filter(Boolean),
      ],
    };
  }).sort((a, b) => (a.originalRank ?? Infinity) - (b.originalRank ?? Infinity) || a.title.localeCompare(b.title));
  const rows = [
    ['Original Analyst ranking', ({ score, originalRank }) => originalRank == null ? 'Unrecorded' : `#${originalRank} · ${score}/100`],
    ...(adjusted ? [['Exploratory ranking', ({ rank, total }) => rank == null ? 'Unranked · incomplete scores or weights' : `#${rank} · ${Number(total.toFixed(2))}/100`]] : []),
    ['Hard constraint status', ({ feasibility }) => <strong data-status={feasibility}>{feasibilityText[feasibility]}</strong>],
    ['Revised hard constraints and objectives', ({ assessment }) => <EvidenceList items={(assessment?.checks ?? []).filter(({ status }) => status !== 'not_applicable')} empty="No strategy checks recorded." />],
    ['Strengths', ({ evaluation }) => <EvidenceList items={visibleAgentItems(evaluation?.strengths)} />],
    ['Risks and trade-offs', ({ evaluation, details }) => <EvidenceList items={visibleAgentItems([...(evaluation?.risks ?? []), ...(details?.tradeoffs ?? [])])} />],
    ...types.map((type) => [`${type[0].toUpperCase() + type.slice(1)} outcome`, (option) => <ScenarioCell record={record} analysis={analysis} type={type} option={option} />]),
    ['Unresolved challenges', (option) => <EvidenceList items={option.challenges} empty="No unresolved challenge recorded." />],
    ['Evidence and assumptions', ({ assessment, evaluation }) => <EvidenceList items={[...(assessment?.estimates ?? []),
      ...visibleAgentItems(evaluation?.assumptions).map((text) => `Analyst assumption · ${text}`),
      ...visibleAgentItems(evaluation?.unknowns).map((text) => `Analyst unknown · ${text}`)]} />],
    ['Integrity findings', ({ assessment }) => <EvidenceList items={assessment?.findings ?? []} empty="No findings recorded for this strategy." />],
  ];

  return <section aria-labelledby="comparison-title">
    <div className="intelligence-heading"><div><h3 id="comparison-title">Compare strategies</h3>
      <p>Compare recorded evidence and feasibility alongside preference rankings. A violated hard requirement stays violated at every preference rank.</p></div></div>
    <p className="intelligence-note">Original Judge recommendation · <strong>{record.assessment?.recommendation?.status === 'insufficient' ? 'No strategy selected' : recommended ? strategyName(record, recommended) : 'Unrecorded'}</strong>
      {view?.readiness ? ` · ${view.readiness}` : ' · Readiness unrecorded'}</p>
    {Boolean(view?.baselineChecks.length || view?.unmeasured.length || view?.findings.some(({ decisionWide }) => decisionWide)) && <details className="intelligence-details"><summary>Decision-wide requirements and findings</summary>
      <AssessmentList items={[...view.baselineChecks, ...view.unmeasured, ...view.findings.filter(({ decisionWide }) => decisionWide)]} />
    </details>}
    {!options.length ? <p className="intelligence-note">No strategy details were retained for this decision.</p> :
      <div className="intelligence-scroll" role="region" aria-label="Scrollable strategy comparison" tabIndex={0}>
        <table className="intelligence-table comparison-table"><caption>Recorded strategy comparison</caption>
          <thead><tr><th scope="col">Evidence</th>{options.map(({ id, title }) => <th scope="col" key={id}>{title}{id === recommended && <small>Judge recommendation</small>}</th>)}</tr></thead>
          <tbody>{rows.map(([name, render]) => <tr key={name}><th scope="row">{name}</th>
            {options.map((option) => <td key={option.id}>{render(option)}</td>)}</tr>)}</tbody>
        </table>
      </div>}
  </section>;
}
