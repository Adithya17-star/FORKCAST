import test from 'node:test';
import assert from 'node:assert/strict';
import { simulatorScenarioSchemaForType } from '../backend/agents/schemas.js';
import { scenarioConsistencyDiagnostics, scenarioStrategyRepairs, completeDisagreement, scenarioActivityCatalog, scenarioComparisonInputs, scenarioConsistencyIssues } from '../backend/scenario-consistency.js';
import { judgeComplianceIssues } from '../backend/decision-integrity.js';

const strategies = [
  { id: 'product', title: 'Build the product', activities: ['prototype development'], description: 'Test a prototype with potential customers.' },
  { id: 'services', title: 'Consulting practice', activities: ['consulting revenue'], description: 'Offer advisory services directly.' },
];
const projection = {
  metric: 'monthly_revenue', unit: 'INR', month: 6, value: 170_000,
  basis: 'Assumes contracted service capacity and renewals remain fixed.',
};
const item = (scenarioOutcome, extra = {}) => ({
  strategyId: 'product', outcome: scenarioOutcome, assumptions: ['The contracted capacity stays fixed.'],
  consequences: [], earlyWarnings: ['Prototype testing falls behind.'], risks: ['The engineering team misses milestones.'],
  projections: [projection], ...extra,
});
const scenario = (type, output) => ({ type, outcome: `${type === 'realistic' ? 'Demand stalls' : 'Demand accelerates'} as the program changes.`, strategyOutcomes: [output] });

test('scenario warnings and evidence must stay scoped to their strategy or declare a shared activity', () => {
  const optimistic = scenario('optimistic', item('New users adopt the prototype.', { earlyWarnings: ['Consulting revenue may arrive after the development invoice.'] }));
  assert.match(scenarioConsistencyIssues(optimistic, strategies, [], {})[0], /earlyWarnings references an unrelated activity/);
  optimistic.strategyOutcomes[0].sharedActivities = [{
    strategyId: 'services', activity: 'consulting revenue', relationship: 'Consulting revenue funds the prototype under a shared budget.',
  }];
  assert.deepEqual(scenarioConsistencyIssues(optimistic, strategies, [], {}), []);
  optimistic.strategyOutcomes[0].sharedActivities[0].relationship = 'No explanation is available.';
  assert.ok(scenarioConsistencyIssues(optimistic, strategies, [], {}).some((issue) => issue.includes('sharedActivities')));
});

test('identical values require an evidenced unchanged driver while qualitative consequences stay distinct', () => {
  const optimistic = scenario('optimistic', item('New users adopt the prototype.'));
  const prior = scenarioComparisonInputs([optimistic], {});
  const realistic = scenario('realistic', item('Only the original users complete the trial.'));
  assert.match(scenarioConsistencyIssues(realistic, strategies, prior, {})[0], /unchangedProjections/);
  realistic.strategyOutcomes[0].unchangedProjections = [{
    metric: 'monthly_revenue', unit: 'INR', month: 6, assumptionIndex: 0,
    explanation: 'Contracted capacity stays fixed even as trial demand changes.',
  }];
  assert.deepEqual(scenarioConsistencyIssues(realistic, strategies, prior, {}), []);
  realistic.strategyOutcomes[0].assumptions = ['Unknown'];
  assert.ok(scenarioConsistencyIssues(realistic, strategies, prior, {}).some((issue) => issue.includes('unchangedProjections')));
  realistic.strategyOutcomes[0].outcome = optimistic.strategyOutcomes[0].outcome;
  assert.ok(scenarioConsistencyIssues(realistic, strategies, prior, {}).some((issue) => issue.includes('consequence distinct')));
});

test('unexplained repeated estimates are isolated without requesting a new driver or dropping unrelated evidence', () => {
  const prior = scenarioComparisonInputs([scenario('optimistic', item('Clients renew.'))], {});
  const delivery = { metric: 'delivery', unit: 'days', month: 1, value: 7, basis: 'Assumes seven working days for delivery.' };
  const current = scenario('realistic', item('Renewals slow.', { projections: [projection, delivery] }));
  const issues = scenarioConsistencyDiagnostics(current, strategies, prior, {});
  const schema = simulatorScenarioSchemaForType(['product', 'services'], 'realistic');
  const [plan] = scenarioStrategyRepairs(current, schema, issues);
  assert.deepEqual(plan.fields, []);
  assert.deepEqual(plan.retained.evidenceGaps, ['measurement']);
  assert.deepEqual(plan.retained.projections, [delivery]);
});

test('consulting services stay in scope for a documented hybrid and foreign references stay guarded', () => {
  const options = [
    ...strategies,
    { id: 'hybrid', title: 'Hybrid growth', description: 'Integrates immediate consulting revenue with phased product development.' },
  ];
  const risk = 'Delays in software consulting services could leave the hybrid short of cash.';
  const hybrid = scenario('optimistic', item('Pilot bookings increase.', { strategyId: 'hybrid', risks: [risk] }));
  assert.deepEqual(scenarioConsistencyIssues(hybrid, options, [], {}), []);
  assert.deepEqual(scenarioActivityCatalog(options).at(-1).activities, ['consulting']);
  hybrid.strategyOutcomes[0].strategyId = 'product';
  assert.match(scenarioConsistencyIssues(hybrid, options, [], {})[0], /risks references an unrelated activity/);
  hybrid.strategyOutcomes[0].sharedActivities = [{
    strategyId: 'services', activity: 'consulting revenue', relationship: 'Consulting contracts fund the product pilot through a shared budget.',
  }];
  assert.deepEqual(scenarioConsistencyIssues(hybrid, options, [], {}), []);
  hybrid.strategyOutcomes[0].strategyId = 'hybrid';
  hybrid.strategyOutcomes[0].risks = ['Consulting practice lacks signed customers.'];
  hybrid.strategyOutcomes[0].sharedActivities = [];
  assert.match(scenarioConsistencyIssues(hybrid, options, [], {})[0], /risks references an unrelated activity of services/);
});

test('Judge cannot use an optimistic amount as a realistic result or accept a dangling explanation', () => {
  const supplied = { ...projection, evidence: 'supported' };
  const assessment = {
    version: 7, requirements: [], baselineChecks: [], findings: [], strategies: [{
      strategyId: 'product', checks: [], estimates: [], compliance: 'unknown',
      scenarios: [
        { type: 'optimistic', estimates: [supplied], checks: [] },
        { type: 'realistic', estimates: [{ ...supplied, value: 150_000 }], checks: [] },
      ],
    }],
  };
  const claim = 'The realistic scenario projects monthly revenue of INR 170,000 at month six.';
  assert.ok(judgeComplianceIssues({ executiveSummary: claim }, assessment, 'product').length);
  assert.deepEqual(judgeComplianceIssues({ executiveSummary: claim.replace('170,000', '150,000') }, assessment, 'product'), []);
  assert.equal(completeDisagreement('The development strategy needs considerable upfront capital. Without'), false);
  assert.equal(completeDisagreement('The development strategy needs considerable upfront capital because.'), false);
  assert.equal(completeDisagreement('The cautious estimate assumes deliveries take longer than the earlier agent allowed.'), true);
});
