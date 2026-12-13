import { decimalDistance, targetDifference } from '../backend/judge-requirements.js';
import { measureKey } from '../backend/decision-measures.js';

const statuses = {
  satisfied: 'Satisfied on current evidence', violated: 'Violated', unknown: 'Unknown', not_applicable: 'Not applicable',
  unresolved: 'Unresolved', partially_mitigated: 'Partially mitigated', deferred: 'Deferred', resolved: 'Resolved',
};
const stageNames = { strategist: 'Strategist', analyst: 'Analyst', devilsAdvocate: 'Devil’s Advocate', revision: 'Revision', simulator: 'Simulator', judge: 'Judge' };
const numeric = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 15 });
const quantity = (value, unit) => value == null ? 'Unknown' : `${numeric.format(value)} ${unit ?? '(unit unrecorded)'}`;
export const formatQuantity = quantity;
const month = (value) => value == null ? '' : ` at month ${value}`;
const metric = (value) => value.replaceAll('_', ' ');
const estimateLabel = {
  supported: 'Model estimate based on stated assumptions',
  unsupported: 'Unsupported model estimate',
  narrative_only: 'Unmatched narrative claim',
  conflicting: 'Conflicting measurement',
  unreconciled: 'Unreconciled scenario estimate',
};

export function decisionCheckText(check, difference, unit, hypothetical = false) {
  const status = hypothetical && check.status === 'satisfied' ? 'Satisfied under these assumptions' : statuses[check.status];
  const result = [status ?? 'Unknown'];
  if (check.value != null) result.push(quantity(check.value, unit));
  if (difference) {
    if (difference.kind === 'at_target') result.push('At target');
    else if (difference.kind === 'strict_boundary') result.push('Value sits at a strict boundary');
    else result.push(`${quantity(difference.value, unit)} ${difference.kind}`);
  }
  if (check.reason) result.push(check.reason);
  return result.join(' · ');
}

export function judgePlanViewData(judge, simulation) {
  const differences = {
    shortfall: 'shortfall', surplus: 'surplus', excess: 'excess', headroom: 'headroom',
  };
  const targets = (judge?.requirementTargets ?? []).map((row) => {
    const basis = { baseline: 'Supplied baseline', revision: 'Revised plan projection', realistic: 'Realistic scenario projection' }[row.basis];
    const kind = row.difference?.kind;
    const margin = !kind ? '' : kind === 'strict_boundary' ? ' · At the strict boundary'
      : kind === 'at_target' ? ' · At the target'
        : ` · ${row.basis === 'baseline' ? 'Measured' : 'Projected'} ${differences[kind]} ${quantity(row.difference.value, row.unit)}`;
    return {
      id: row.requirementId, status: row.status,
      text: `${row.label} · ${row.kind === 'hard' ? 'Required target' : 'Objective target'} ${row.operator} ${quantity(row.target, row.unit)}${month(row.month)} · ${basis} ${quantity(row.assessedValue, row.unit)}${margin} · ${statuses[row.status]}`,
    };
  });
  const counts = { satisfied: 0, violated: 0, unknown: 0 };
  for (const row of targets) counts[Object.hasOwn(counts, row.status) ? row.status : 'unknown']++;
  const requirementSummary = targets.length
    ? `Recorded checks for the selected strategy · ${counts.violated} violated · ${counts.unknown} unknown · ${counts.satisfied} satisfied on the recorded basis. See the action plan for targets and projections.`
    : null;
  const targetsById = new Map(targets.map((row) => [row.id, row]));
  const realistic = simulation?.scenarios?.find((scenario) => scenario.type === 'realistic');
  const warnings = judge?.requirementTargets && realistic?.strategyOutcomes?.find((item) => item.strategyId === judge.recommendedStrategyId)?.earlyWarnings;
  return {
    targets, requirementSummary,
    actions: (judge?.actionPlan ?? []).map((item) => ({
      ...item,
      scheduleLabel: item.source === 'requirement_check' ? `${item.timeframe} · Application verification step` : item.timeframe,
      target: targetsById.get(item.requirementId),
    })),
    earlyWarnings: visibleAgentItems(warnings || []),
  };
}

function estimateLine(entry) {
  const label = entry.source === 'target' ? 'Target or requirement, excluded from compliance'
    : entry.source === 'computed' && entry.evidence === 'supported' ? 'Computed from supplied cash flows' : estimateLabel[entry.evidence] ?? 'Model estimate';
  return `${label} · ${metric(entry.metric)} · ${quantity(entry.value, entry.unit)}${month(entry.month)} — ${entry.basis}`;
}

function cashFlowLine(check) {
  const heading = `Cumulative cash flow${month(check.month)}`;
  if (check.status !== 'reconciled') return `${heading} · ${check.status === 'conflicting' ? 'Conflicting' : 'Unknown'} · ${check.reason}`;
  const amount = (value) => quantity(value, check.unit);
  const revenue = check.recognizedRevenue == null ? '' : ` · recognized revenue ${amount(check.recognizedRevenue)}, tracked separately`;
  return `${heading} · opening ${amount(check.startingCapital)} · fixed costs ${amount(check.fixedExpenses)} · receipts ${amount(check.cashReceipts)} · additional costs ${amount(check.additionalExpenses)} · funding ${amount(check.fundingReceived)} · debt proceeds ${amount(check.debtProceeds)} · debt repayments ${amount(check.debtRepayments)} · ending cash ${amount(check.endingCash)}${revenue} · ${check.source === 'computed' ? 'supplied inputs' : 'modeled assumptions'}`;
}

export function scenarioEvidenceNotes(strategy, scenario, requirements) {
  return (scenario.cashFlows ?? []).flatMap((row) => {
    if (row.status !== 'reconciled') return [];
    const key = measureKey({ ...row, metric: 'cash_reserve' });
    const unreconciled = scenario.estimates.some((entry) => measureKey(entry) === key && entry.value === row.endingCash && entry.evidence === 'unreconciled');
    const revised = strategy.estimates.filter((entry) => measureKey(entry) === key && entry.evidence === 'supported');
    const missingChange = unreconciled && revised.length && revised.every((entry) => entry.value === revised[0].value) &&
      row.endingCash !== revised[0].value && !scenario.reconciliations.some((entry) => measureKey(entry) === key);
    if (!missingChange) return [];
    const prior = revised[0].value;
    const delta = quantity(decimalDistance(row.endingCash, prior), row.unit);
    const unknownCheck = scenario.checks.some(({ requirementId, status }) => {
      const requirement = requirements.get(requirementId);
      return status === 'unknown' && requirement && measureKey(requirement) === key;
    });
    return [`Cash arithmetic reconciles to ${quantity(row.endingCash, row.unit)}${month(row.month)}. The ${delta} ${row.endingCash > prior ? 'increase' : 'decrease'} from the revised ${quantity(prior, row.unit)} needs a matching quantified explanation.${unknownCheck ? ' The reserve check remains Unknown.' : ''}`];
  });
}

function calculationLine({ challengeId, status, claimed, computed, unit }) {
  const amount = (value) => unit ? quantity(value, unit) : value == null ? 'Unknown' : numeric.format(value);
  if (status === 'correct') return `${challengeId} · Arithmetic checked · ${amount(computed)}. This verifies the operation only.`;
  if (status === 'incorrect') return `${challengeId} · Incorrect arithmetic · claimed ${amount(claimed)}, computed ${amount(computed)}.`;
  return `${challengeId} · Arithmetic unverified.`;
}

export function visibleAgentItems(items = []) {
  return [...new Set(items.flatMap((item) => {
    if (typeof item !== 'string') return [];
    const text = item.trim();
    return /[\p{L}\p{N}]/u.test(text) && !/^(?:todo|tbd|placeholder|sample text)$/i.test(text) ? [text] : [];
  }))];
}

export function assessmentViewData(assessment, strategyName) {
  if (!assessment) return null;
  const requirements = new Map(assessment.requirements.map((item) => [item.id, item]));
  const checkRow = (check) => {
    const requirement = requirements.get(check.requirementId);
    const threshold = `${requirement.operator} ${quantity(requirement.value, requirement.unit)}${month(requirement.month)}`;
    const source = { supplied: 'supplied', computed: 'computed' }[check.source] ?? 'model estimate';
    const value = check.value == null ? '' : ` · ${quantity(check.value, requirement.unit)} (${source})`;
    const status = check.status === 'violated' && requirement.kind === 'objective' ? 'Objective shortfall' : statuses[check.status];
    const gap = targetDifference(requirement, check);
    const distance = gap?.kind === 'strict_boundary' ? ' · value sits at a strict boundary'
      : gap && gap.kind !== 'at_target' ? ` · ${quantity(gap.value, requirement.unit)} ${gap.kind}` : '';
    return {
      id: check.requirementId, status: check.status,
      text: `${requirement.kind === 'hard' ? 'Hard constraint' : 'Objective'} · ${requirement.label} (${threshold}) — ${status}${value}${distance}${check.reason ? `. ${check.reason}` : ''}`,
    };
  };
  const cash = assessment.fixedCash;
  const fixedCostLines = cash?.periods.map((item) => [
    `Month ${item.month} fixed expenses · ${quantity(item.fixedExpenses, cash.unit)}`,
    `Month ${item.month} capital after fixed expenses · ${quantity(item.remainingCapital, cash.unit)}`,
    ...(item.month === cash.horizon ? [`Additional spending capacity while preserving the minimum reserve · ${quantity(item.additionalSpendingCapacity, cash.unit)}`] : []),
  ]).flat() ?? [];
  if (cash && !cash.horizon) fixedCostLines.push('Decision horizon · Unknown');
  const groups = new Map();
  for (const { stage, code, message, strategyIds } of assessment.findings) {
    const key = JSON.stringify([stage, code, message]);
    if (!groups.has(key)) groups.set(key, { stage, code, message, ids: new Set(), decisionWide: false });
    const group = groups.get(key);
    if (!strategyIds.length) group.decisionWide = true;
    for (const id of strategyIds) group.ids.add(id);
  }
  const findings = [...groups.values()].map(({ stage, code, message, ids, decisionWide }) => {
    const strategyIds = [...ids];
    const scope = strategyIds.length ? ` · Strategies: ${strategyIds.map(strategyName).join(', ')}` : '';
    return { stage, code, message, strategyIds, decisionWide, text: `${stageNames[stage]} · ${message}${scope}` };
  });
  const challenges = assessment.challenges.map((item) => ({
    ...item,
    text: `${item.challengeId} · ${item.disposition ?? 'awaiting review'} · ${statuses[item.status]}${item.evidence ? `. ${item.evidenceSource === 'computed' ? 'Computed evidence' : 'Model-reported mitigation'} · ${item.evidence}` : ''}`,
  }));
  return {
    noFullyCompliant: assessment.noFullyCompliant ? 'No fully compliant strategy has been identified.' : null,
    readiness: assessment.recommendation?.status === 'insufficient' ? 'Insufficient evidence for a recommendation'
      : assessment.recommendation?.status === 'conditional' ? 'Conditional recommendation'
      : assessment.recommendation?.status === 'ready' ? 'Recommendation supported by recorded checks' : null,
    blockers: assessment.recommendation?.blockers ?? [],
    facts: assessment.facts.map((item) => `${metric(item.metric)} · ${quantity(item.value, item.unit)}${month(item.month)}`),
    unmeasured: assessment.unmeasured.map((item) => `${item.kind === 'hard' ? 'Hard constraint' : 'Objective'} · ${item.label} — Unknown`),
    requirementWording: [...new Set([...assessment.requirements, ...assessment.unmeasured]
      .flatMap((item) => (item.originalWording ?? []).filter((wording) => wording !== item.label)))],
    baselineChecks: assessment.baselineChecks.map(checkRow),
    fixedCostLines,
    calculations: (assessment.calculations ?? []).map(calculationLine),
    findings,
    criticalUnknowns: visibleAgentItems(assessment.criticalUnknowns),
    strategies: assessment.strategies.map((item) => ({
      id: item.strategyId, name: strategyName(item.strategyId),
      compliance: item.compliance, complianceText: item.compliance === 'not_applicable' ? 'No applicable hard constraints recorded' : statuses[item.compliance],
      checks: item.checks.map(checkRow),
      estimates: item.estimates.map(estimateLine),
      cashFlows: (item.cashFlows ?? []).map(cashFlowLine),
      scenarios: item.scenarios.map((scenario) => ({
        type: scenario.type,
        checks: scenario.checks.map(checkRow),
        estimates: assessment.version >= 5 ? scenario.estimates.map(estimateLine) : [],
        cashFlows: (scenario.cashFlows ?? []).map(cashFlowLine),
        evidenceNotes: scenarioEvidenceNotes(item, scenario, requirements),
        reconciliations: scenario.reconciliations.map((entry) => `${metric(entry.metric)} changes from ${quantity(entry.baseline, entry.unit)} to ${quantity(entry.value, entry.unit)}${month(entry.month)} · ${entry.explanation}`),
      })),
      findings: findings.filter((entry) => entry.strategyIds.includes(item.strategyId)),
      challenges: challenges.filter((entry) => entry.strategyId === item.strategyId),
    })),
  };
}

export function assessmentMarkdown(view) {
  if (!view) return '';
  const bullets = (items) => items.map((item) => `- ${item}`).join('\n');
  const section = (title, items) => items.length ? `### ${title}\n\n${bullets(items)}\n\n` : '';
  const checks = (items) => items.map((item) => item.text);
  return '\n## Decision integrity\n\n' + [view.readiness, view.noFullyCompliant, bullets(view.blockers)].filter(Boolean).join('\n\n') + '\n\n' +
    section('Supplied measurements', view.facts) +
    section('Computed baseline assuming no revenue or additional expenditure', view.fixedCostLines) +
    section('Arithmetic checks', view.calculations) +
    section('Unmeasured requirements', view.unmeasured) + section('Baseline requirement checks', checks(view.baselineChecks)) +
    section('Original requirement wording', view.requirementWording ?? []) +
    section('Critical unknowns', view.criticalUnknowns) + section('Integrity findings', checks(view.findings)) +
    view.strategies.map((strategy) => `### ${strategy.name}\n\n**Hard constraint compliance:** ${strategy.complianceText}\n\n${bullets([
      ...checks(strategy.checks), ...strategy.estimates, ...strategy.cashFlows, ...checks(strategy.challenges),
      ...strategy.scenarios.flatMap((scenario) => [...checks(scenario.checks), ...scenario.estimates, ...scenario.cashFlows, ...scenario.reconciliations, ...(scenario.evidenceNotes ?? [])].map((text) => `${scenario.type} · ${text}`)),
    ])}\n\n`).join('');
}
