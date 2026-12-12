import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDecision } from '../backend/decision-integrity.js';
import { whatIfEvidence, whatIfResult } from '../src/decision-what-if.js';
import { assessmentViewData, assessmentMarkdown, decisionCheckText } from '../src/decision-assessment.js';

const facts = [
  { metric: 'starting_capital', unit: 'INR', value: 1_000_000 },
  { metric: 'monthly_fixed_expenses', unit: 'INR', value: 120_000 },
  { metric: 'decision_horizon', unit: 'months', value: 6 },
];
const reserve = { id: 'reserve', label: 'Minimum reserve', metric: 'cash_reserve', operator: '>=', unit: 'INR', value: 200_000, month: 6, kind: 'hard' };
const ledger = {
  unit: 'INR', month: 6, recognizedRevenue: 300_000, cashReceipts: 30_000, additionalExpenses: 140_000,
  fundingReceived: 0, debtProceeds: 30_000, debtRepayments: 10_000,
  basis: 'Assumes outstanding invoices settle after close and lenders receive scheduled payments.',
};
const recordFor = (requirements, facts, cashFlows = []) => {
  const input = { integrityVersion: 7, measures: { facts, requirements } };
  const revision = { strategies: [{ id: 'pilot', cashFlows }] };
  return { ...input, report: { recommendedStrategyId: 'pilot' }, assessment: evaluateDecision(input, { revision }),
    stages: { revision: { output: revision } } };
};

test('financial what-if uses the cash identity, keeps revenue separate, and retains the original report', () => {
  const record = recordFor([reserve], facts, [ledger]);
  const before = JSON.stringify(record);
  const evidence = whatIfEvidence(record, 'pilot', 'revision');
  const result = whatIfResult(evidence, { cash: { 'cash_receipts:6': 45_000, 'recognized_revenue:6': 900_000 } });
  assert.equal(result.originalCash.endingCash, 190_000);
  assert.equal(result.cash.endingCash, 205_000);
  assert.equal(result.recognizedRevenue, 900_000);
  assert.equal(result.checks[0].original.status, 'violated');
  assert.deepEqual(result.checks[0].difference, { kind: 'surplus', value: 5_000 });
  assert.equal(result.checks[0].modified.status, 'satisfied');
  assert.match(decisionCheckText(result.checks[0].modified, result.checks[0].difference, 'INR', true), /^Satisfied under these assumptions/);
  assert.equal(whatIfResult(evidence, { cash: { 'recognized_revenue:6': 900_000 } }).checks[0].modified.value, 190_000);
  assert.equal(whatIfResult(evidence, { targets: { reserve: 180_000 } }).checks[0].modified.status, 'satisfied');
  assert.equal(JSON.stringify(record), before);
});

test('missing movements stay unknown and horizon changes do not extrapolate amounts or move requirement dates', () => {
  const record = recordFor([reserve], facts, [{ ...ledger, cashReceipts: undefined }]);
  const evidence = whatIfEvidence(record, 'pilot', 'revision');
  const incomplete = whatIfResult(evidence, { cash: { starting_capital: 1_050_000 } });
  assert.match(incomplete.cash.reason, /cash receipts/);
  assert.equal(incomplete.checks[0].modified.status, 'unknown');
  assert.equal(whatIfResult(evidence, { cash: { 'cash_receipts:6': 0 } }).cash.endingCash, 160_000);
  const changed = whatIfResult(evidence, { horizon: 5, cash: { 'cash_receipts:6': 50_000 } });
  assert.equal(changed.month, 5);
  assert.equal(changed.cashInputs.find(({ key }) => key === 'cash_receipts:5').value, null);
  assert.equal(changed.checks[0].requirement.month, 6);
  assert.match(changed.checks[0].modified.reason, /beyond/);
});

test('non-financial what-if evaluates explicit measurements and threshold changes at their recorded scope', () => {
  const req = { ...reserve, id: 'latency', label: 'Response time', metric: 'latency', unit: 'ms', value: 140, month: undefined, operator: '<', scope: 'baseline' };
  const record = recordFor([req], [{ metric: 'latency', unit: 'ms', value: 160 }]);
  const evidence = whatIfEvidence(record, 'pilot', 'revision');
  const original = whatIfResult(evidence);
  assert.deepEqual(evidence.units, []);
  assert.equal(original.checks[0].original.status, 'violated');
  const changed = whatIfResult(evidence, { measurements: { [original.checks[0].measurementKey]: 130 } });
  assert.equal(changed.checks[0].modified.status, 'satisfied');
  assert.deepEqual(changed.checks[0].difference, { kind: 'headroom', value: 10 });
});

test('the report and export explain why a reconciled ledger still has an unknown check', () => {
  const record = recordFor([reserve], facts, [ledger]);
  const outcome = {
    strategyId: 'pilot', outcome: 'Expenses fall.', assumptions: [], earlyWarnings: [], consequences: [],
    cashFlows: [{ ...ledger, additionalExpenses: 125_000 }],
  };
  const outputs = { revision: record.stages.revision.output, simulator: { scenarios: [{ type: 'optimistic', strategyOutcomes: [outcome] }] } };
  const result = evaluateDecision(record, outputs);
  const original = JSON.stringify(result);
  const scenario = result.strategies[0].scenarios[0];
  assert.equal(scenario.cashFlows[0].status, 'reconciled');
  assert.equal(scenario.checks[0].status, 'unknown');
  const view = assessmentViewData(result, () => 'Pilot');
  const [note] = view.strategies[0].scenarios[0].evidenceNotes;
  assert.match(note, /205,000 INR.*15,000 INR increase.*190,000 INR.*reserve check remains Unknown/);
  assert.ok(assessmentMarkdown(view).includes(note));
  assert.equal(JSON.stringify(result), original);
});
