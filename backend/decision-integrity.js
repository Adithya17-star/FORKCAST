import { asOfMonth, currencyValues, decisionMeasures, financialFacts, financialMeasurement, fixedCashBaseline, measureKey, metricLabel } from './decision-measures.js';
import { checkArithmetic } from './decision-calculations.js';
import { narrativeMeasurements, reconcileProjections } from './projection-evidence.js';
import { reconcileCashFlow } from './cash-flow.js';

const fits = (left, operator, right) => ({ '>=': left >= right, '>': left > right, '<=': left <= right, '<': left < right, '=': left === right })[operator];
const sentences = (texts) => texts.filter(Boolean).flatMap((text) => text.split(/\n|;|(?<=[.!?])\s+|,\s+(?=[a-z])|\band\s+(?=(?:ending|cash|monthly)\b)/i));
const sameNumber = (left, right) => Math.abs(left - right) <= Number.EPSILON * Math.max(1, Math.abs(left), Math.abs(right)) * 4;

function projections(item, texts, horizon) {
  const authored = (item?.projections ?? []).map((projection) => ({ ...projection, source: 'model_estimate' }));
  const parsed = sentences(texts).flatMap((sentence) => {
    if (/\b(?:minimum|maximum|target|threshold|at least|at most|below|above|between|up to|must|needs? to)\b/i.test(sentence)) return [];
    const value = financialMeasurement(sentence, horizon);
    return value ? [{ ...value, basis: sentence.trim(), source: 'model_estimate', fromNarrative: true }] : [];
  });
  return [...authored, ...parsed.filter((item) => !authored.some((value) => measureKey(value) === measureKey(item) && value.value === item.value))];
}

export function assessRequirement(entries, requirement) {
  const comparable = entries.filter((entry) => entry.source !== 'target' && measureKey(entry) === measureKey(requirement));
  if (!comparable.length) return { status: 'unknown', value: null, reason: entries.some((entry) => entry.metric === requirement.metric) ? 'Unit or time horizon differs or is missing.' : 'No matching value was supplied or projected.' };
  if (comparable.some((entry) => entry.value !== comparable[0].value)) return { status: 'unknown', value: null, reason: 'Conflicting values for the same unit and month.' };
  if (comparable.some((entry) => entry.evidence === 'conflicting')) return { status: 'unknown', value: null, reason: 'Narrative and structured measurements could not be reconciled.' };
  const usable = comparable.find((entry) => entry.evidence === undefined || entry.evidence === 'supported');
  if (!usable) return { status: 'unknown', value: null, reason: 'A supported, reconciled measurement is needed.' };
  return { status: fits(usable.value, requirement.operator, requirement.value) ? 'satisfied' : 'violated', value: usable.value, source: usable.source };
}

function forecastIssues(entries, requirements, add) {
  for (const metric of new Set(entries.map((entry) => entry.metric))) {
    const group = entries.filter((entry) => entry.metric === metric);
    if (group.some((entry) => group.some((other) => measureKey(other) === measureKey(entry) && other.value !== entry.value))) {
      add('conflicting_values', `Conflicting ${metricLabel(metric)} values for the same unit and month.`);
    }
    const expected = requirements.filter((item) => item.metric === metric);
    if (expected.length && group.some((entry) => !entry.fromNarrative && (
      !expected.some((item) => item.unit === entry.unit) ||
      (entry.month === undefined && expected.every((item) => item.month !== undefined))))) {
      add('unit_or_horizon', `${metricLabel(metric)} uses a different unit or omits the required time horizon.`);
    }
  }
}

function narrativeComparisons(text, strategies, estimates, requirements, impliedStrategyId) {
  const normal = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const claim = normal(text).match(/\b(higher|greater|more|lower|less|equal)\b(.+?)\b(?:than|as)\b/);
  if (!claim) return [];
  const normalized = normal(text);
  const left = normalized.slice(0, claim.index);
  const right = normalized.slice(claim.index + claim[0].length);
  const identify = (phrase) => strategies.map(({ id, title }) => ({ id, aliases: [normal(id), normal(title), normal(title).replace(/ strategy$/, '')] }))
    .map(({ id, aliases }) => ({ id, length: Math.max(0, ...aliases.filter((alias) => alias && ` ${phrase} `.includes(` ${alias} `)).map((alias) => alias.length)) }))
    .sort((a, b) => b.length - a.length)
    .filter(({ length }) => length > 0)[0]?.id;
  const leftStrategyId = identify(left) ?? impliedStrategyId;
  const rightStrategyId = identify(right);
  if (!leftStrategyId || !rightStrategyId || leftStrategyId === rightStrategyId) return [];
  const metrics = [
    [/\brevenue\b/, 'monthly_revenue'], [/\b(?:cash reserves?|ending cash)\b/, 'cash_reserve'],
  ].filter(([pattern]) => pattern.test(claim[2])).map(([, metric]) => metric);
  return metrics.flatMap((metric) => {
    const month = asOfMonth(text);
    const forMetric = (item) => item.metric === metric && (month === undefined || month === item.month);
    const requested = requirements.filter(forMetric);
    const candidates = requested.length ? requested : [...(estimates.get(leftStrategyId) ?? []), ...(estimates.get(rightStrategyId) ?? [])].filter(forMetric);
    const scopes = [...new Map(candidates.map((item) => [measureKey(item), item])).values()];
    const operator = /lower|less/.test(claim[1]) ? '<' : claim[1] === 'equal' ? '=' : '>';
    return scopes.length === 1 ? [{ ...scopes[0], leftStrategyId, rightStrategyId, operator }] : [];
  });
}

function checkComparisons(analyst, strategies, estimates, requirements, add) {
  const claims = [
    ...(analyst?.numericalComparisons ?? []),
    ...(analyst?.comparisons ?? []).flatMap((claim) => narrativeComparisons(claim, strategies, estimates, requirements)),
    ...(analyst?.evaluations ?? []).flatMap((item) => [...(item.strengths ?? []), ...(item.risks ?? [])]
      .flatMap((claim) => narrativeComparisons(claim, strategies, estimates, requirements, item.strategyId))),
  ];
  for (const claim of claims) {
    const left = estimates.get(claim.leftStrategyId);
    const right = estimates.get(claim.rightStrategyId);
    const ids = [claim.leftStrategyId, claim.rightStrategyId].filter((id) => estimates.has(id));
    const a = left && assessRequirement(left, claim);
    const b = right && assessRequirement(right, claim);
    const label = `${metricLabel(claim.metric)} comparison between ${claim.leftStrategyId} and ${claim.rightStrategyId}`;
    if (a?.value == null || b?.value == null || left === right) add('unsupported_comparison', `Unverified ${label}. Comparable values, units and months are required.`, ids);
    else if (!fits(a.value, claim.operator, b.value)) add('incorrect_comparison', `Incorrect ${label}: ${a.value} ${claim.operator} ${b.value} is false (${claim.unit}${claim.month ? `, month ${claim.month}` : ''}).`, ids);
  }
}

function challengeEvidence(outputs, measures, add, normalized) {
  const resolutions = new Map((outputs.revision?.challengeResolutions ?? []).map((item) => [item.challengeId, item]));
  return (outputs.devilsAdvocate?.challenges ?? []).map((challenge) => {
    const resolution = resolutions.get(challenge.challengeId);
    const cashClaim = financialMeasurement(challenge.failureCondition, measures.horizon, normalized);
    let verifiedRebuttal = null;
    if (cashClaim?.metric === 'cash_reserve' && /\b(?:below|under|less than)\b/i.test(challenge.failureCondition)) {
      const baseline = fixedCashBaseline(measures, [cashClaim.month]);
      const calculated = baseline?.periods[0];
      const extra = calculated?.remainingCapital - cashClaim.value;
      const comparable = baseline?.unit === cashClaim.unit && calculated?.remainingCapital != null;
      const fixedOnly = /\bfixed (?:operating )?(?:expenses|costs) alone\b/i.test(challenge.failureCondition);
      const explanation = comparable && extra >= 0
        ? `Fixed expenses alone leave ${baseline.unit} ${calculated.remainingCapital} at month ${cashClaim.month}. Falling below the threshold requires more than ${baseline.unit} ${extra} in further net outflow.`
        : 'This cash threshold lacks a matching fixed-cost baseline or documented net outflow.';
      if (comparable && fixedOnly && extra >= 0 && resolution?.disposition === 'rejected') verifiedRebuttal = explanation;
      else if (!comparable || !fixedOnly || extra >= 0) add('unverified_cash_stress', `${challenge.challengeId}: ${explanation} Treat it as a stress hypothesis.`, [challenge.strategyId]);
    } else if (/\b(?:cash|capital|revenue|expenses|costs|outflow)\b/i.test(challenge.failureCondition) && currencyValues(challenge.failureCondition, normalized).length) {
      add('unverified_financial_challenge', `${challenge.challengeId}: the financial failure claim needs a cash-flow or expenditure calculation tied to its amounts and time periods. Treat it as a stress hypothesis.`, [challenge.strategyId]);
    }
    // A revised plan and a model assertion can document mitigation work, but do not verify completion.
    const claimedStatus = resolution?.mitigationStatus;
    const canCreditProgress = claimedStatus === 'partially_mitigated' && Boolean(resolution.mitigationEvidence);
    if (claimedStatus === 'resolved' && !verifiedRebuttal) add('unverified_resolution', `${challenge.challengeId}: resolution requires independent evidence of completed mitigation.`, [challenge.strategyId]);
    return {
      challengeId: challenge.challengeId, strategyId: challenge.strategyId,
      disposition: resolution?.disposition ?? null,
      status: verifiedRebuttal ? 'resolved' : canCreditProgress ? 'partially_mitigated' : claimedStatus === 'deferred' ? 'deferred' : 'unresolved',
      evidence: verifiedRebuttal ?? resolution?.mitigationEvidence ?? null,
      evidenceSource: verifiedRebuttal ? 'computed' : resolution?.mitigationEvidence ? 'model_estimate' : null,
    };
  });
}

export function evaluateDecision(input, outputs = {}) {
  const refined = input.integrityVersion >= 5;
  const cashFlowIntegrity = input.integrityVersion >= 7;
  const measures = decisionMeasures(input);
  const cashFlowByStage = new Map();
  const findings = [];
  const add = (stage, code, message, strategyIds = []) => {
    if (!findings.some((item) => item.stage === stage && item.message === message && JSON.stringify(item.strategyIds) === JSON.stringify(strategyIds))) {
      findings.push({ stage, code, message, strategyIds });
    }
  };
  const original = outputs.strategist?.strategies ?? [];
  const evaluations = new Map((outputs.analyst?.evaluations ?? []).map((item) => [item.strategyId, item]));
  const collect = (item, texts, stage, strategyId) => {
    if (!refined) return projections(item, texts, measures.horizon);
    const { entries, findings: issues } = reconcileProjections(item?.projections, texts, cashFlowIntegrity);
    for (const issue of issues) add(stage, issue.code, issue.message, [strategyId]);
    if (cashFlowIntegrity && item) {
      const cashFlows = reconcileCashFlow({ ...measures, entries, rows: item.cashFlows }, (code, message) => add(stage, code, message, [strategyId]));
      cashFlowByStage.set(`${stage}:${strategyId}`, cashFlows);
    }
    return entries;
  };
  const originalEstimates = new Map(original.map((item) => {
    const evaluation = evaluations.get(item.id);
    return [item.id, [...collect(item, [item.description, item.rationale], 'strategist', item.id),
      ...collect(evaluation, [], 'analyst', item.id)]];
  }));
  const { requirements, unmeasured } = measures;
  const strategyRequirements = requirements.filter((item) => item.scope === 'strategy');
  for (const stage of ['strategist', 'revision']) {
    for (const claim of outputs[stage]?.knownFacts ?? []) {
      for (const fact of financialFacts({ context: claim }, cashFlowIntegrity)) {
        if (!measures.facts.some((item) => measureKey(item) === measureKey(fact) && item.value === fact.value)) {
          add(stage, 'unsupported_fact', `A model-stated ${metricLabel(fact.metric)} fact lacks a matching supplied value.`);
        }
      }
    }
  }
  const baselineChecks = requirements.filter((item) => item.scope === 'baseline').map((item) => ({
    requirementId: item.id, ...assessRequirement(measures.facts, item),
  }));
  checkComparisons(outputs.analyst, original, originalEstimates, strategyRequirements, (...args) => add('analyst', ...args));
  const challenges = challengeEvidence(outputs, measures, (code, message, ids) => add(code === 'unverified_resolution' ? 'revision' : 'devilsAdvocate', code, message, ids), cashFlowIntegrity);
  const calculations = refined ? (outputs.devilsAdvocate?.challenges ?? []).flatMap((challenge) => checkArithmetic(
    challenge.calculations,
    [challenge.weakness, challenge.failureCondition, challenge.counterargument, challenge.mitigation],
  ).map((calculation) => {
    const { status, claimed, computed, unit } = calculation;
    if (status === 'incorrect') add('devilsAdvocate', 'incorrect_arithmetic', `${challenge.challengeId}: arithmetic gives ${computed}${unit ? ` ${unit}` : ''}. The model claimed ${claimed}.`, [challenge.strategyId]);
    if (status === 'unverified') add('devilsAdvocate', 'unverified_arithmetic', `${challenge.challengeId}: the arithmetic claim could not be verified.`, [challenge.strategyId]);
    return { ...calculation, challengeId: challenge.challengeId, strategyId: challenge.strategyId };
  })) : [];
  const scenarioGaps = [];
  if (refined) for (const scenario of outputs.simulator?.scenarios ?? []) {
    if (scenario.evidenceStatus === 'unavailable') scenarioGaps.push({ type: scenario.type });
    for (const row of scenario.strategyOutcomes ?? []) {
      if (row.evidenceGaps?.length) scenarioGaps.push({ type: scenario.type, strategyId: row.strategyId, fields: row.evidenceGaps });
      if (row.evidenceStatus === 'unavailable') scenarioGaps.push({ type: scenario.type, strategyId: row.strategyId });
    }
    if (narrativeMeasurements([scenario.outcome, ...(scenario.assumptions ?? []), ...(scenario.consequences ?? []), ...(scenario.earlyWarnings ?? [])], cashFlowIntegrity).length) {
      add('simulator', 'unlinked_scenario_measurement', `${scenario.type}: an overview measurement has no strategy ID. Use the strategy-specific estimates for comparison.`);
    }
  }
  for (const challenge of challenges) {
    if (challenge.status === 'resolved' && calculations.some((item) => item.challengeId === challenge.challengeId && item.status !== 'correct')) {
      Object.assign(challenge, { status: 'unresolved', evidence: null, evidenceSource: null });
    }
  }

  const strategies = (outputs.revision?.strategies ?? original).map((strategy) => {
    const strategyId = strategy.id;
    const estimates = outputs.revision ? collect(strategy, [strategy.description, strategy.rationale], 'revision', strategyId) : originalEstimates.get(strategyId);
    forecastIssues(estimates, strategyRequirements, (code, message) => add(outputs.revision ? 'revision' : 'strategist', code, message, [strategyId]));
    const checks = requirements.map((item) => ({ requirementId: item.id, ...(item.scope === 'baseline'
      ? { status: 'not_applicable', value: null, reason: 'Evaluated once against the supplied baseline.' }
      : assessRequirement(estimates, item)) }));
    const scenarios = (outputs.simulator?.scenarios ?? []).flatMap((scenario) => {
      const outcome = scenario.strategyOutcomes?.find((item) => item.strategyId === strategyId);
      if (!outcome) return [];
      // Never substitute the Revision estimate or a cash baseline for a missing scenario.
      if (outcome.evidenceStatus === 'unavailable') return [{
        type: scenario.type, evidenceStatus: 'unavailable', estimates: [], reconciliations: [],
        checks: strategyRequirements.map(({ id }) => ({
          requirementId: id, status: 'unknown', value: null, reason: 'Strategy scenario evidence is unavailable.',
        })),
      }];
      const narrative = [outcome.outcome, ...outcome.consequences, ...(refined ? [...outcome.assumptions, ...outcome.earlyWarnings] : []),
        ...(cashFlowIntegrity ? outcome.risks ?? [] : [])];
      const { entries: scenarioEstimates, findings: scenarioFindings } = refined
        ? reconcileProjections(outcome.projections, narrative, cashFlowIntegrity)
        : { entries: projections(outcome, narrative, measures.horizon), findings: [] };
      const flag = (code, message) => add('simulator', code, `${scenario.type}: ${message}`, [strategyId]);
      for (const issue of scenarioFindings) flag(issue.code, issue.message);
      const cashFlows = cashFlowIntegrity && !outcome.evidenceGaps?.includes('cash')
        ? reconcileCashFlow({ ...measures, entries: scenarioEstimates, rows: outcome.cashFlows }, flag) : [];
      forecastIssues(scenarioEstimates, strategyRequirements, flag);
      const reconciliations = [];
      for (const estimate of scenarioEstimates) {
        if (refined && estimate.evidence !== 'supported') continue;
        const references = estimates.filter((entry) => measureKey(entry) === measureKey(estimate) && (!refined || entry.evidence === 'supported'));
        if (!references.length || references.some((entry) => entry.value !== references[0].value)) {
          if (estimates.some((entry) => entry.metric === estimate.metric) && !references.length) flag('scenario_unit_or_horizon', `${metricLabel(estimate.metric)} unit or month differs from the revised projection. The values cannot be reconciled.`);
          else if (estimate.change) flag('scenario_missing_baseline', `${metricLabel(estimate.metric)} includes a numeric change without a unique matching revised value.`);
          if (refined && estimate.change) estimate.evidence = 'unreconciled';
          continue;
        }
        const base = references[0].value;
        if (base === estimate.value && !estimate.change) continue;
        if (estimate.change && sameNumber(base + estimate.change.delta, estimate.value)) {
          reconciliations.push({ metric: estimate.metric, unit: estimate.unit, month: estimate.month ?? null, baseline: base, value: estimate.value, ...estimate.change });
        } else {
          flag('unexplained_scenario_difference', `${metricLabel(estimate.metric)} changes from ${base} to ${estimate.value} ${estimate.unit}${estimate.month ? ` at month ${estimate.month}` : ''} without a matching quantified explanation.`);
          if (refined) estimate.evidence = 'unreconciled';
        }
      }
      if (input.scenarioValidationVersion === 4 && (scenarioEstimates.some((entry) => entry.evidence !== 'supported') ||
          cashFlows.some((flow) => flow.status === 'conflicting')) &&
          outcome.evidenceStatus !== 'unavailable') {
        const gap = scenarioGaps.find((item) => item.strategyId === strategyId && item.type === scenario.type);
        if (!gap) scenarioGaps.push({ strategyId, type: scenario.type, fields: ['measurement'] });
        else if (!gap.fields.includes('measurement')) gap.fields = [...gap.fields, 'measurement'];
      }
      return {
        type: scenario.type, estimates: scenarioEstimates, reconciliations, ...(cashFlows.length ? { cashFlows } : {}),
        checks: strategyRequirements.map((item) => ({ requirementId: item.id, ...assessRequirement(scenarioEstimates, item) })),
      };
    });
    for (const risk of outputs.judge?.recommendedStrategyId === strategyId ? outputs.judge.riskAnalysis ?? [] : []) {
      for (const estimate of projections(null, [risk.risk], measures.horizon)) {
        const matches = (item) => measureKey(item) === measureKey(estimate) && item.value === estimate.value && (!refined || item.evidence === 'supported');
        if (!estimates.some(matches) && !scenarios.some((scenario) => scenario.estimates.some(matches))) {
          add('judge', 'unsupported_risk_number', `Risk register ${metricLabel(estimate.metric)} has no matching revised or scenario projection. Verify its assumptions and source.`, [strategyId]);
        }
      }
    }
    const applicable = [...checks.filter((item) => item.status !== 'not_applicable'), ...baselineChecks];
    const hard = applicable.filter((check) => requirements.find((item) => item.id === check.requirementId).kind === 'hard');
    const compliance = hard.some((item) => item.status === 'violated') ? 'violated'
      : hard.some((item) => item.status === 'unknown') || unmeasured.some((item) => item.kind === 'hard') ? 'unknown'
        : hard.length ? 'satisfied' : 'not_applicable';
    const cashFlows = cashFlowByStage.get(`${outputs.revision ? 'revision' : 'strategist'}:${strategyId}`);
    return { strategyId, estimates, checks, scenarios, compliance, ...(cashFlows?.length ? { cashFlows } : {}) };
  });
  for (const exclusion of outputs.simulator?.excludedStrategies ?? []) {
    add('simulator', 'unsupported_exclusion', 'An exclusion from scenario coverage has no verified infeasibility evidence.', [exclusion.strategyId]);
  }
  const insufficient = input.scenarioValidationVersion === 4 && outputs.simulator &&
    outputs.simulator.scenarios.every((scenario) => scenario.strategyOutcomes.every((row) => !row.outcome)) &&
    !strategies.some((strategy) => strategy.scenarios.some((scenario) => scenario.estimates.some((entry) => entry.evidence === 'supported')));
  const selected = strategies.find((item) => item.strategyId === outputs.judge?.recommendedStrategyId);
  const blockers = (strategy) => {
    const relevant = findings.filter((item) => !item.strategyIds.length || item.strategyIds.includes(strategy.strategyId));
    const pending = challenges.filter((item) => item.strategyId === strategy.strategyId && item.status !== 'resolved');
    const realistic = strategy.scenarios.find((scenario) => scenario.type === 'realistic');
    const realisticHard = realistic?.checks.filter((check) => requirements.find((item) => item.id === check.requirementId).kind === 'hard') ?? [];
    return [
      ...(strategy.compliance === 'violated' ? ['Revise the plan to meet every violated hard constraint.'] : []),
      ...(scenarioGaps.length ? ['Verify missing scenario evidence before committing to any strategy.'] : []),
      ...(strategy.compliance === 'unknown' ? ['Verify the hard constraints with missing or unmeasured evidence.'] : []),
      ...(realisticHard.some((item) => item.status === 'violated') ? ['Address hard constraint violations in the realistic scenario.'] : []),
      ...(realisticHard.some((item) => item.status === 'unknown') ? ['Verify hard constraints with missing values in the realistic scenario.'] : []),
      ...([...strategy.checks, ...baselineChecks].some((check) => check.status === 'violated' && requirements.find((item) => item.id === check.requirementId).kind === 'objective') ? ['Disclose the objective shortfall and test how to close it.'] : []),
      ...([...strategy.checks, ...baselineChecks].some((check) => check.status === 'unknown' && requirements.find((item) => item.id === check.requirementId).kind === 'objective') || unmeasured.some((item) => item.kind === 'objective') ? ['Verify the objectives with unknown outcomes.'] : []),
      ...(pending.length ? [`Verify remaining mitigation for ${pending.map((item) => item.challengeId).join(', ')}.`] : []),
      ...(relevant.length ? ['Reconcile the flagged evidence and unsupported claims.'] : []),
      ...(outputs.analyst?.keyUnknowns?.length ? ['Test the critical unknowns identified by the Analyst.'] : []),
    ];
  };
  const noFullyCompliant = Boolean(strategies.length && (requirements.some((item) => item.kind === 'hard') || unmeasured.some((item) => item.kind === 'hard')) && !strategies.some((item) => item.compliance === 'satisfied'));
  const selectionBlockers = selected ? blockers(selected) : [];
  return {
    ...measures, fixedCash: fixedCashBaseline(measures), baselineChecks, strategies, findings, challenges,
    ...(scenarioGaps.length ? { scenarioGaps } : {}),
    ...(refined ? { version: cashFlowIntegrity ? 7 : 5, calculations } : {}),
    criticalUnknowns: outputs.analyst?.keyUnknowns ?? [], noFullyCompliant,
    recommendation: insufficient ? { status: 'insufficient', blockers: ['Obtain strategy-specific scenario evidence before selecting a strategy.'] } : selected ? { strategyId: selected.strategyId, status: selectionBlockers.length ? 'conditional' : 'ready', blockers: selectionBlockers } : null,
  };
}

// Decision-wide comparison is incomplete even when the gap belongs to an alternative.
export function partialJudgeSummary(assessment, strategyId, rankings) {
  if (!assessment?.scenarioGaps?.length) return null;
  const selected = rankings.find((item) => item.strategyId === strategyId);
  if (!selected) return null;
  const total = assessment.strategies.length * 3;
  const missing = assessment.scenarioGaps.filter((gap) => gap.strategyId && (!gap.fields || gap.fields.some((field) => ['outcome', 'repeated-outcome'].includes(field)))).length;
  const coverage = missing ? `Validated strategy outcomes cover ${total - missing} of ${total} scenario comparisons.`
    : assessment.scenarioGaps.some((gap) => gap.fields) ? 'The scenario comparison contains gaps in the available evidence.'
      : 'All strategy rows passed validation, but at least one scenario overview is unavailable.';
  return {
    executiveSummary: `${coverage} The Judge selected a provisional strategy for further review.`,
    recommendation: 'Consider this strategy only after verifying the missing scenario evidence and addressing the recorded constraints.',
    confidence: { level: 'unavailable', rationale: 'ForkCast withheld the evidence rating because the scenario comparison is incomplete.' },
    reasons: [
      `The Analyst ranked this strategy ${selected.rank} of ${rankings.length} with a score of ${selected.score}/100. The score alone cannot establish feasibility.`,
      'Review the available tradeoffs, risks and requirement checks alongside the missing scenarios.',
    ],
  };
}

export const insufficientJudge = {
  executiveSummary: 'Scenario evidence is insufficient to recommend a strategy.',
  recommendation: 'Defer selection until strategy-specific consequences or supported estimates are available.',
  confidence: { level: 'unavailable', rationale: 'There is insufficient evidence to compare strategies.' },
  reasons: ['No distinct strategy outcome or supported scenario estimate was established.'],
  alternatives: [], riskAnalysis: [], assumptions: [], uncertainties: ['Strategy-specific consequences remain unknown.'],
  actionPlan: [{ timeframe: 'Before selection', action: 'Gather evidence for each strategy and reassess the scenarios.' }],
  agentDisagreements: [], requirementTargets: [],
};

export function eligibleRecommendationIds(assessment) {
  const compliant = assessment.strategies.filter((item) => item.compliance === 'satisfied');
  return (compliant.length ? compliant : assessment.strategies).map((item) => item.strategyId);
}

export function judgeComplianceIssues(output, assessment, strategyId) {
  if (assessment.version >= 5) return refinedJudgeIssues(output, assessment, strategyId);
  const strategy = assessment.strategies.find((item) => item.strategyId === strategyId);
  if (!strategy) return [];
  const phrases = sentences([output.executiveSummary, output.recommendation, ...(output.reasons ?? []), output.confidence?.rationale]);
  const gap = (metric) => [...strategy.checks, ...assessment.baselineChecks].some((check) =>
    ['violated', 'unknown'].includes(check.status) && assessment.requirements.some((item) => item.id === check.requirementId && item.metric === metric));
  const unconditional = phrases.filter((phrase) => !/\b(?:if|cannot|does not|neither|not fully|no fully|would need|only when|subject to|verify|until|fails? to)\b/i.test(phrase));
  const mismatch = unconditional.some((phrase) => (
    (['violated', 'unknown'].includes(strategy.compliance) && /\b(?:satisfies|meets|complies with|respects) (?:all|every|each|the) (?:hard )?(?:constraints?|requirements?)\b|\bfully compliant\b/i.test(phrase)) ||
    (gap('cash_reserve') && /\b(?:satisfies|meets|achieves|clears|exceeds) (?:the )?(?:minimum |required )?(?:ending )?cash reserve\b/i.test(phrase)) ||
    (gap('monthly_revenue') && /\b(?:satisfies|meets|achieves|exceeds) (?:the )?(?:target monthly revenue|(?:monthly )?revenue target)\b/i.test(phrase))
  ));
  return mismatch ? ['Judge narrative asserts that the selected strategy meets a violated or unverified requirement. State the gap and the verification or revision needed.'] : [];
}

function refinedJudgeIssues(output, assessment, strategyId) {
  const decisionText = [output.executiveSummary, output.recommendation, ...(output.reasons ?? []), output.confidence?.rationale,
    ...(output.riskAnalysis ?? []).flatMap(({ risk, mitigation }) => [risk, mitigation]),
    ...(assessment.version >= 7 ? [output.analystScoreReview?.overrideReason] : [])];
  const groups = [{ strategyId, texts: decisionText }, ...(output.alternatives ?? []).map((item) => ({ strategyId: item.strategyId, texts: [item.whyNot] }))];
  const issues = [];
  if (assessment.scenarioGaps?.length) {
    const unavailable = new Set(assessment.scenarioGaps.map(({ type }) => type));
    const prose = [...decisionText, ...groups.slice(1).flatMap(({ texts }) => texts),
      ...(output.assumptions ?? []), ...(output.uncertainties ?? []),
      ...(output.agentDisagreements ?? []).map(({ resolution }) => resolution),
      ...(output.actionPlan ?? []).map(({ action }) => action)];
    if (sentences(prose).some((phrase) => {
      if (/\b(?:all (?:three )?scenarios|every scenario|across (?:all )?scenarios)\b/i.test(phrase)) return true;
      const references = phrase.toLowerCase().matchAll(/\b(optimistic|realistic|pessimistic)\s+(?:scenario|case|projection|forecast|outcome|estimate|result|simulation)s?\b/g);
      return [...references].some(([, type]) => unavailable.has(type)) &&
        !/\b(?:missing|unavailable|unverified|unknown)\b/i.test(phrase);
    })) {
      issues.push('The scenario comparison is incomplete. Omit claims about affected scenarios and rely on validated upstream evidence.');
    }
    if (sentences(prose).some((text) => /^(?:proceed|commit|implement|adopt|launch)\b.{0,36}\b(?:immediately|unconditionally|without (?:further )?(?:review|verification))\b/i.test(text.trim()))) {
      issues.push('The comparison is incomplete. Require verification before committing to the selected strategy.');
    }
  }
  const caveat = /\b(?:if|unless|cannot|does not|neither|not fully|no fully|would need|only when|subject to|until|fails? to|unverified|unconfirmed|has yet to|needs? verification)\b/i;
  const modeled = /\b(?:scenario|simulation|projection|project(?:s|ed|ing)|estimat(?:e|es|ed|ing)|assuming|would|could|may|hypothetical)\b/i;
  const funding = /\b(?:meets?|satisfies?|respects?|complies with)\s+(?:all|every|each|the)\s+(?:hard\s+)?(?:constraints?|requirements?)\b|\bfully compliant\b/i;
  const assertReserve = /\b(?:maintains|maintaining|maintained|will maintain|keeps?|satisfies?|meets?|achieves?|clears?|exceeds?)\s+(?:(?:the|a|its)\s+)?(?:(?:minimum|required|ending)\s+)*cash reserves?\b|\bcash reserves?\s+(?:will\s+)?(?:stays?|remains?|is maintained)\b/i;
  const assertRevenue = /\b(?:meets?|achieves?|satisfies?|exceeds?|reaches?)\s+(?:the\s+)?(?:target monthly revenue|(?:monthly )?revenue target)\b/i;
  if (assessment.recommendation?.status === 'conditional' && output.recommendation &&
      /\b(?:adopt|commit to|launch|proceed with|pursue|implement|choose)\b/i.test(output.recommendation) &&
      !caveat.test(output.recommendation) && !/\b(?:conditional|depends on|pending|only after|before (?:committing|acting|proceeding))\b/i.test(output.recommendation)) {
    issues.push('Judge recommendation must state what to verify before committing to the conditional strategy.');
  }
  for (const group of groups) {
    const strategy = assessment.strategies.find((item) => item.strategyId === group.strategyId);
    if (!strategy) continue;
    const texts = group.texts.filter(Boolean);
    const unsupportedStress = assessment.findings.some(({ code, strategyIds }) => strategyIds.includes(group.strategyId) &&
      ['incorrect_arithmetic', 'unverified_arithmetic', 'unverified_financial_challenge', 'unverified_cash_stress'].includes(code));
    if (checkArithmetic([], texts).some((claim) => claim.status === 'incorrect')) issues.push(`Judge text for ${group.strategyId} repeats incorrect arithmetic. Use the verified calculation or describe the uncertainty without the equation.`);
    const unsafe = sentences(texts).some((phrase) => {
      if (caveat.test(phrase)) return false;
      if (funding.test(phrase) && ['violated', 'unknown'].includes(strategy.compliance)) return true;
      if (unsupportedStress && currencyValues(phrase, assessment.version >= 7).length &&
          /\b(?:cash shortfall|funding (?:gap|shortfall)|(?:cash|capital) (?:would be |is )?depleted|additional (?:cash|capital|funding))\b/i.test(phrase) &&
          !/\b(?:hypothesis|hypothetical|assuming|under the assumption)\b/i.test(phrase)) return true;
      const claims = narrativeMeasurements([phrase], assessment.version >= 7);
      const named = assessment.version >= 7 ? [...new Set(phrase.toLowerCase().match(/\b(?:optimistic|realistic|pessimistic)\b/g) ?? [])] : [];
      const scenario = named.length === 1 ? strategy.scenarios.find(({ type }) => type === named[0]) : null;
      if (named.length && claims.length && (!scenario || claims.some((claim) => !scenario.estimates.some((estimate) =>
        estimate.evidence === 'supported' && estimate.value === claim.value && measureKey(estimate) === measureKey(claim))))) return true;
      if (modeled.test(phrase)) {
        const estimates = scenario?.estimates ?? [...strategy.estimates, ...strategy.scenarios.flatMap((scenario) => scenario.estimates)];
        return claims.some((claim) => !estimates.some((estimate) => estimate.evidence === 'supported' &&
          estimate.value === claim.value && measureKey(estimate) === measureKey(claim)));
      }
      const checks = [...(scenario?.checks ?? strategy.checks), ...assessment.baselineChecks];
      const needsQualification = (metric) => checks.some((check) => check.status !== 'not_applicable' &&
        (check.status !== 'satisfied' || check.source === 'model_estimate') &&
        assessment.requirements.some((item) => item.id === check.requirementId && item.metric === metric));
      return (assertReserve.test(phrase) && needsQualification('cash_reserve')) || (assertRevenue.test(phrase) && needsQualification('monthly_revenue')) ||
        claims.some((measurement) => needsQualification(measurement.metric));
    });
    if (unsafe) issues.push(`Judge text for ${group.strategyId} treats a requirement or estimate as confirmed. Qualify the modeled result within the same claim and state what remains to verify.`);
  }
  return issues;
}
