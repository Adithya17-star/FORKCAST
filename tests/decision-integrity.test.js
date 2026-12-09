import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformWithEsbuild } from 'vite';
import { evaluateDecision, eligibleRecommendationIds, judgeComplianceIssues } from '../backend/decision-integrity.js';
import { agentOutputIssues, validateDecisionInput } from '../backend/validation.js';
import { analysisViewData, reportMarkdown } from '../src/api.js';
import { visibleAgentItems } from '../src/decision-assessment.js';

const input = {
  title: 'Six-month startup decision',
  question: 'Which strategy should the startup pursue?',
  context: 'Starting capital: INR 1,000,000.\nMonthly fixed operating expenses: INR 120,000.\nDecision horizon: six months.\nFour employees.',
  constraints: ['No additional debt or external funding', 'Minimum ending cash reserve: INR 200,000'],
  objectives: 'Target monthly revenue by month six: INR 200,000.',
};

function projection(metric, value, { unit = 'INR', month = 6, ...rest } = {}) {
  return { metric, value, unit, month, basis: 'Estimate supplied in the regression fixture.', ...rest };
}

function benchmark() {
  const strategies = [
    ['ai', 'AI product', 180_000, 160_000], ['consult', 'Consulting only', 150_000, 130_000], ['hybrid', 'Hybrid strategy', 170_000, 140_000],
  ].map(([id, title, revenue, cash]) => ({ id, title, description: `Explore the ${title} option.`, projections: [projection('monthly_revenue', revenue), projection('cash_reserve', cash)] }));
  return {
    strategist: { strategies }, revision: { strategies: structuredClone(strategies), challengeResolutions: [
      { challengeId: 'challenge-03', disposition: 'accepted', rationale: 'The risk requires additional cash monitoring.', mitigationStatus: 'partially_mitigated', mitigationEvidence: 'The revised plan adds an early spending checkpoint.' },
    ] },
    analyst: { evaluations: [{ strategyId: 'ai', score: 72 }, { strategyId: 'consult', score: 65 }, { strategyId: 'hybrid', score: 78 }], comparisons: ['The hybrid strategy has higher revenue and cash reserves than the AI product strategy.'], keyUnknowns: ['Variable costs and monthly collections.'] },
    devilsAdvocate: { challenges: [{ challengeId: 'challenge-03', strategyId: 'hybrid', failureCondition: 'Cash reserves could fall below INR 50,000 by month three.' }] },
    simulator: { scenarios: [{ type: 'realistic', strategyOutcomes: [{ strategyId: 'hybrid', outcome: 'Ending cash reserve: INR 200,000.', assumptions: [], consequences: [] }] }] },
    judge: { recommendedStrategyId: 'hybrid', confidence: { score: 0.92, level: 'high', rationale: 'The model favored the combined strategy.' }, riskAnalysis: [{ risk: 'Ending cash reserve: INR 140,000.' }] },
  };
}

test('startup benchmark produces fixed-cost arithmetic, violations, shortfalls and a conditional recommendation', () => {
  const stages = benchmark();
  const result = evaluateDecision(input, stages);
  assert.deepEqual(result.fixedCash, { source: 'computed', unit: 'INR', horizon: 6, periods: [
    { month: 3, fixedExpenses: 360_000, remainingCapital: 640_000, additionalSpendingCapacity: null },
    { month: 6, fixedExpenses: 720_000, remainingCapital: 280_000, additionalSpendingCapacity: 80_000 },
  ] });
  assert.equal(result.noFullyCompliant, true);
  assert.deepEqual(result.strategies.map(({ compliance }) => compliance), ['violated', 'violated', 'violated']);
  const hybrid = result.strategies[2];
  const cash = result.requirements.find((item) => item.metric === 'cash_reserve');
  const revenue = result.requirements.find((item) => item.metric === 'monthly_revenue');
  assert.deepEqual(hybrid.checks.find((check) => check.requirementId === cash.id), { requirementId: cash.id, status: 'violated', value: 140_000, source: 'model_estimate' });
  assert.deepEqual(hybrid.checks.find((check) => check.requirementId === revenue.id), { requirementId: revenue.id, status: 'violated', value: 170_000, source: 'model_estimate' });
  assert.equal(hybrid.scenarios[0].checks.find((check) => check.requirementId === cash.id).status, 'satisfied');
  assert.equal(result.findings.filter((item) => item.code === 'incorrect_comparison').length, 2);
  assert.ok(result.findings.some((item) => item.code === 'unexplained_scenario_difference' && /140000 to 200000/.test(item.message)));
  assert.ok(result.findings.some((item) => item.code === 'unverified_cash_stress' && /more than INR 590000/.test(item.message)));
  assert.equal(result.recommendation.status, 'conditional');
  assert.ok(result.recommendation.blockers.some((item) => /violated hard constraint/.test(item)));
  assert.ok(result.recommendation.blockers.some((item) => /objective shortfall/.test(item)));
  assert.ok(result.recommendation.blockers.some((item) => /critical unknowns/.test(item)));
  assert.equal(stages.judge.confidence.score, 0.92);
  assert.equal(judgeComplianceIssues({ executiveSummary: 'No fully compliant strategy has been identified.' }, result, 'hybrid').length, 0);
  assert.equal(judgeComplianceIssues({ recommendation: 'The hybrid plan meets the minimum ending cash reserve.' }, result, 'hybrid').length, 1);
  assert.equal(judgeComplianceIssues({ recommendation: 'The hybrid plan meets the monthly revenue target.' }, result, 'hybrid').length, 1);
});

test('unknown units, timing, missing values and conflicting inputs stay unknown', () => {
  const stages = benchmark();
  stages.revision.strategies[0].projections = [projection('cash_reserve', 900_000, { unit: 'EUR' }), projection('monthly_revenue', 200_000, { month: 4 })];
  stages.revision.strategies[1].projections = [];
  stages.revision.strategies[0].description = 'Projected monthly revenue is INR 200,000.';
  const result = evaluateDecision({ ...input, context: `${input.context}\nStarting capital: INR 2,000,000.` }, stages);
  assert.ok(result.strategies[0].checks.every((check) => check.status === 'unknown' && /unit or time/i.test(check.reason)));
  assert.ok(result.strategies[1].checks.every((check) => check.status === 'unknown' && /no matching/i.test(check.reason)));
  assert.equal(result.fixedCash.periods[1].fixedExpenses, 720_000);
  assert.ok(result.fixedCash.periods.every((item) => item.remainingCapital === null));
  assert.ok(result.findings.some((finding) => finding.code === 'unit_or_horizon'));
  assert.ok(result.unmeasured.some((item) => item.kind === 'hard' && /external funding/.test(item.label)));
});

test('evidence validator accepts valid generic measurements and isolates baseline requirements', () => {
  const generic = { title: 'Capacity planning', question: 'Which plan meets the service level?', measures: {
    facts: [{ metric: 'staff', value: 4, unit: 'people' }],
    requirements: [
      { id: 'staff', label: 'Minimum available staff', kind: 'hard', scope: 'baseline', metric: 'staff', unit: 'people', operator: '>=', value: 3 },
      { id: 'latency', label: 'Service latency', kind: 'hard', metric: 'latency', unit: 'ms', operator: '<', value: 100, month: 2 },
    ],
  } };
  assert.equal(validateDecisionInput(generic).ok, true);
  const wrong = structuredClone(generic);
  wrong.measures.facts.push({ ...wrong.measures.facts[0], value: 5 });
  wrong.measures.requirements[1].operator = 'near';
  assert.equal(validateDecisionInput(wrong).ok, false);
  const plans = ['a', 'b'].map((id, index) => ({ id, title: `Plan ${id}`, projections: [projection('latency', 95 + 10 * index, { unit: 'ms', month: 2 })] }));
  const result = evaluateDecision(generic, { strategist: { strategies: plans }, judge: { recommendedStrategyId: 'a' } });
  assert.equal(result.fixedCash, null);
  assert.equal(result.baselineChecks[0].status, 'satisfied');
  assert.deepEqual(result.strategies.map((item) => item.checks[0].status), ['not_applicable', 'not_applicable']);
  assert.deepEqual(result.strategies.map((item) => item.compliance), ['satisfied', 'violated']);
  assert.equal(result.recommendation.status, 'ready');
  assert.equal(result.noFullyCompliant, false);
  assert.deepEqual(eligibleRecommendationIds(result), ['a']);
  assert.equal(judgeComplianceIssues({ recommendation: 'Plan B meets all hard constraints.' }, result, 'b').length, 1);
  assert.equal(judgeComplianceIssues({ recommendation: 'Proceed only when Plan B meets all hard constraints.' }, result, 'b').length, 0);
});

test('a lower structured threshold cannot replace a stricter supplied constraint with the same label', () => {
  const result = evaluateDecision({ ...input, measures: { requirements: [{
    id: 'cash', label: 'Minimum ending cash reserve: INR 200,000', metric: 'cash_reserve', unit: 'INR', month: 6, value: 100_000, operator: '>=', kind: 'hard',
  }] } }, benchmark());
  const requirements = result.requirements.filter((item) => item.metric === 'cash_reserve');
  assert.deepEqual(requirements.map((item) => item.value), [100_000, 200_000]);
  assert.equal(result.noFullyCompliant, true);
  assert.equal(result.fixedCash.periods[1].additionalSpendingCapacity, 80_000);
});

test('scenario changes require the exact unit, month and a quantified explanation', () => {
  const stages = benchmark();
  const outcome = stages.simulator.scenarios[0].strategyOutcomes[0];
  outcome.projections = [projection('cash_reserve', 200_000, { change: { delta: 60_000, explanation: 'A hypothetical INR 60,000 reduction in discretionary outflows.' } })];
  let result = evaluateDecision(input, stages);
  assert.ok(!result.findings.some((item) => item.code === 'unexplained_scenario_difference'));
  assert.equal(result.strategies[2].scenarios[0].reconciliations[0].delta, 60_000);
  outcome.projections[0].change.delta = 40_000;
  result = evaluateDecision(input, stages);
  assert.ok(result.findings.some((item) => item.code === 'unexplained_scenario_difference'));
  outcome.outcome = 'The estimate covers a shorter period.';
  outcome.projections[0].month = 4;
  result = evaluateDecision(input, stages);
  assert.ok(result.findings.some((item) => item.code === 'scenario_unit_or_horizon'));
  assert.equal(result.strategies[2].scenarios[0].checks[0].status, 'unknown');
});

test('accepting, planning mitigation and verifying a rebuttal are different states', () => {
  const stages = benchmark();
  const resolution = stages.revision.challengeResolutions[0];
  assert.equal(evaluateDecision(input, stages).challenges[0].status, 'partially_mitigated');
  resolution.mitigationStatus = 'resolved';
  let result = evaluateDecision(input, stages);
  assert.equal(result.challenges[0].status, 'unresolved');
  assert.ok(result.findings.some((item) => item.code === 'unverified_resolution'));
  resolution.disposition = 'rejected';
  stages.devilsAdvocate.challenges[0].failureCondition = 'Fixed expenses alone could push cash reserves below INR 50,000 by month three.';
  result = evaluateDecision(input, stages);
  assert.equal(result.challenges[0].status, 'resolved');
  assert.equal(result.challenges[0].evidenceSource, 'computed');
  stages.devilsAdvocate.challenges[0].failureCondition = 'If revenue stops, the plan faces a cash shortfall of INR 360,000 (INR 720,000 fixed expenses minus INR 360,000 remaining capital) by month six.';
  result = evaluateDecision(input, stages);
  assert.equal(result.challenges[0].status, 'unresolved');
  assert.ok(result.findings.some((item) => item.code === 'unverified_financial_challenge'));
});

test('explicit comparisons with an unavailable basis and unsupported financial facts are flagged', () => {
  const stages = benchmark();
  stages.analyst.numericalComparisons = [{ leftStrategyId: 'ai', rightStrategyId: 'consult', metric: 'cash_reserve', operator: '>', unit: 'INR', month: 4 }];
  stages.revision.knownFacts = ['Starting capital: INR 3,000,000.'];
  stages.judge.riskAnalysis[0].risk = 'Ending cash reserve: INR 300,000.';
  const result = evaluateDecision(input, stages);
  assert.ok(result.findings.some((item) => item.code === 'unsupported_comparison'));
  assert.ok(result.findings.some((item) => item.code === 'unsupported_fact'));
  assert.ok(result.findings.some((item) => item.code === 'unsupported_risk_number'));
});

test('rendered report integrity and Markdown export use the same data and preserve legacy ratings', async () => {
  const outputs = benchmark();
  const report = { ...outputs.judge, executiveSummary: 'The startup faces a material capital tradeoff.', recommendation: 'Explore a hybrid plan.', reasons: [], alternatives: [], actionPlan: [], originalStrategies: outputs.strategist.strategies, revisedStrategies: outputs.revision.strategies };
  const record = { ...input, integrityVersion: 4, assessment: evaluateDecision(input, outputs), report };
  const view = analysisViewData(record).assessment;
  const markdown = reportMarkdown(record);
  const componentSource = await readFile(new URL('../src/DecisionAssessment.jsx', import.meta.url), 'utf8');
  const { code } = await transformWithEsbuild(componentSource, 'DecisionAssessment.jsx', { format: 'cjs' });
  const componentModule = { exports: {} };
  Function('module', 'exports', 'require', code)(componentModule, componentModule.exports, createRequire(import.meta.url));
  const markup = renderToStaticMarkup(React.createElement(componentModule.exports.default, { view }));
  const printableText = markup.replace(/<[^>]+>/g, '').replaceAll('&gt;', '>').replaceAll('&lt;', '<').replaceAll('&amp;', '&');
  for (const item of [view.readiness, view.noFullyCompliant, ...view.blockers, ...view.fixedCostLines, ...view.criticalUnknowns, ...view.strategies[2].checks.map(({ text }) => text), ...view.findings.map(({ text }) => text)]) {
    assert.ok(markdown.includes(item), item);
    assert.ok(printableText.includes(item), item);
  }
  assert.match(markdown, /Subjective Judge evidence rating: high \(92\/100\)/);
  const legacy = { ...record, integrityVersion: 2, assessment: undefined, report: { ...report, confidence: { ...report.confidence, score: 74 } } };
  assert.equal(analysisViewData(legacy).assessment, null);
  assert.match(reportMarkdown(legacy), /Confidence: high \(74\/100\)/);
  assert.match(reportMarkdown(legacy), /integrity checks were unrecorded/);
  assert.deepEqual(visibleAgentItems(['', '  ', '\u200b', '…', 'Unknown collections', 'Unknown collections', null]), ['Unknown collections']);
  assert.ok(agentOutputIssues('analyst', { evaluations: [], comparisons: [], keyUnknowns: ['•'] }).some((item) => /keyUnknowns.*placeholder/.test(item)));
});
