import React from 'react';

export function AssessmentList({ items }) {
  return items.length > 0 && <ul className="integrity-list">{items.map((item, index) => (
    <li key={index} data-status={item.status}>{typeof item === 'string' ? item : item.text}</li>
  ))}</ul>;
}

export function StrategyAssessment({ strategy, compact = false }) {
  return <div className="strategy-integrity">
    <p data-status={strategy.compliance}><b>Hard constraint compliance</b> · {strategy.complianceText}</p>
    <AssessmentList items={strategy.checks} />
    {!compact && <AssessmentList items={strategy.estimates} />}
    <AssessmentList items={strategy.cashFlows} />
    <AssessmentList items={strategy.challenges} />
    {compact && <AssessmentList items={strategy.findings} />}
    {strategy.scenarios.map(({ type, checks, estimates, cashFlows, reconciliations, evidenceNotes }) => (checks.length > 0 || estimates.length > 0 || cashFlows.length > 0 || reconciliations.length > 0) && (
      <div key={type} className="scenario-integrity"><b>{type}</b><AssessmentList items={[...checks, ...(!compact ? estimates : []), ...cashFlows, ...reconciliations, ...evidenceNotes]} /></div>
    ))}
  </div>;
}

export default function DecisionAssessment({ view }) {
  if (!view) return <p className="integrity-unrecorded">Decision integrity checks were unrecorded for this run.</p>;
  const sections = [
    ['Supplied measurements', view.facts],
    ['Computed baseline assuming no revenue or additional expenditure', view.fixedCostLines],
    ['Arithmetic checks', view.calculations],
    ['Unmeasured requirements', view.unmeasured],
    ['Original requirement wording', view.requirementWording ?? []],
    ['Baseline requirement checks', view.baselineChecks],
    ['Critical unknowns', view.criticalUnknowns],
    ['Integrity findings', view.findings],
  ];
  return <section className="integrity-section">
    <h3>Decision integrity</h3>
    {view.readiness && <p className="integrity-readiness"><b>{view.readiness}</b></p>}
    {view.noFullyCompliant && <p className="integrity-alert">{view.noFullyCompliant}</p>}
    <AssessmentList items={view.blockers} />
    {sections.map(([title, items]) => items.length > 0 && <div key={title} className="integrity-group"><h4>{title}</h4><AssessmentList items={items} /></div>)}
    {view.strategies.map((strategy) => <div className="integrity-group" key={strategy.id}><h4>{strategy.name}</h4><StrategyAssessment strategy={strategy} /></div>)}
  </section>;
}
