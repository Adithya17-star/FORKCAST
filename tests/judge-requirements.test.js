import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDecision } from '../backend/decision-integrity.js';
import { judgeActionIssues, judgeRequirementNarrativeIssues, judgeRequirementTargets } from '../backend/judge-requirements.js';

const requirement = (id, metric, label, unit, operator, value, month, scope = 'strategy') =>
  ({ id, metric, label, unit, operator, value, month, scope, kind: 'hard' });
const requirements = [
  requirement('cash', 'cash_reserve', 'Minimum cash reserve', 'INR', '>=', 200_000, 6),
  requirement('revenue', 'monthly_revenue', 'Revenue objective', 'USD', '>', 12_000, 4),
  requirement('latency', 'service_latency', 'Service latency cap', 'ms', '<=', 10, 2),
  requirement('response', 'response_time', 'Response time', 'ms', '<', 10, 3),
  requirement('staff', 'staff_count', 'Required staff count', 'people', '=', 5, 7, 'baseline'),
  requirement('waste', 'waste', 'Waste limit', 'kg', '<=', 10, 3),
];
const estimate = (id, value) => {
  const { metric, unit, month } = requirements.find((row) => row.id === id);
  return { metric, unit, month, value, basis: 'Assumes the existing team continues at its contracted capacity.' };
};
const revised = [
  estimate('cash', 190_000), estimate('revenue', 12_125), estimate('latency', 9.25),
  estimate('response', 10), estimate('waste', 11),
];
const strategy = { id: 'pilot', title: 'Pilot', projections: revised };
const assessment = evaluateDecision({
  integrityVersion: 6,
  measures: { requirements, facts: [{ metric: 'staff_count', unit: 'people', month: 7, value: 6 }] },
}, {
  strategist: { strategies: [strategy] },
  revision: { strategies: [strategy] },
  simulator: { scenarios: [{
    type: 'realistic',
    strategyOutcomes: [{ strategyId: 'pilot', projections: revised.filter((item) => item.metric !== 'service_latency'), assumptions: [], consequences: [], earlyWarnings: [] }],
  }] },
  judge: { recommendedStrategyId: 'pilot' },
});
const targets = judgeRequirementTargets(assessment, 'pilot');

test('action check differences respect the operator, unit and measurement period', () => {
  const result = targets.map(({ requirementId, basis, month, status, difference }) => [requirementId, basis, month, status, difference]);
  assert.deepEqual(result, [
    ['cash', 'realistic', 6, 'violated', { kind: 'shortfall', value: 10_000 }],
    ['revenue', 'realistic', 4, 'satisfied', { kind: 'surplus', value: 125 }],
    ['latency', 'realistic', 2, 'unknown', undefined],
    ['response', 'realistic', 3, 'violated', { kind: 'strict_boundary', value: 0 }],
    ['staff', 'baseline', 7, 'violated', { kind: 'excess', value: 1 }],
    ['waste', 'realistic', 3, 'violated', { kind: 'excess', value: 1 }],
  ]);
  assert.equal(targets.find((row) => row.requirementId === 'latency').assessedValue, undefined);
  const revisionOnly = structuredClone(assessment);
  revisionOnly.strategies[0].scenarios = [];
  assert.deepEqual(judgeRequirementTargets(revisionOnly, 'pilot')[2].difference, { kind: 'headroom', value: 0.75 });
  assert.equal(assessment.recommendation.status, 'conditional');
});

test('differences use the input decimals and a non-strict boundary can be satisfied', () => {
  const fixture = structuredClone(assessment);
  fixture.requirements[0].value = 123.4;
  const check = fixture.strategies[0].scenarios[0].checks[0];
  check.value = 123.3;
  assert.deepEqual(judgeRequirementTargets(fixture, 'pilot')[0].difference, { kind: 'shortfall', value: 0.1 });
  check.value = 123.4;
  check.status = 'satisfied';
  assert.deepEqual(judgeRequirementTargets(fixture, 'pilot')[0].difference, { kind: 'at_target', value: 0 });
});

test('Judge checks common positive compliance claims in the override, recommendation and actions', () => {
  const issues = (output) => judgeRequirementNarrativeIssues(output, requirements);
  assert.equal(issues({ analystScoreReview: { overrideReason: 'The realistic plan meets the minimum cash reserve.' } }).length, 1);
  assert.equal(issues({ recommendation: 'The realistic scenario complies with the service latency cap.' }).length, 1);
  assert.equal(issues({ analystScoreReview: { overrideReason: 'The required cash reserve is INR 190,000.' } }).length, 1);
  assert.equal(issues({ actionPlan: [{ action: 'Proceed. The strategy is fully compliant.' }] }).length, 1);
  assert.deepEqual(issues({ recommendation: 'Proceed only if the pilot meets the service latency cap.' }), []);
  assert.deepEqual(issues({ analystScoreReview: { overrideReason: 'A pilot makes staffing needs easier to test.' } }), []);
});

test('actions link to an applicable metric and keep numeric requirements and warning thresholds out of prose', () => {
  const verify = (action, requirementId, timeframe = 'This week') => judgeActionIssues([{ action, requirementId, timeframe }], targets);
  assert.deepEqual(verify('Verify cash reserve at month six.', 'cash'), []);
  assert.deepEqual(verify('Record invoice dates and collections.', undefined), []);
  assert.deepEqual(verify('Validate the service latency cap.', 'latency', 'Week one'), []);
  assert.match(verify('Verify cash reserve.', 'revenue')[0], /link to the structured metric/);
  assert.match(verify('Verify cash reserve.', undefined)[0], /link to the structured metric/);
  assert.match(verify('Reconcile the receipts.', 'missing')[0], /applicable requirement/);
  assert.match(verify('Verify cash reserve at month three.', 'cash')[0], /measurement period/);
  assert.match(verify('Use INR 190,000 as the cash reserve target.', 'cash')[0], /numerical targets/);
  assert.match(verify('Use 190000 as the planning reserve.', 'cash')[0], /numerical targets/);
  assert.match(verify('Alert if service latency exceeds 11 ms.', 'latency')[0], /thresholds/);
});
