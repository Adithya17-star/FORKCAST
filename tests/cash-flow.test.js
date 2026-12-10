import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDecision } from '../backend/decision-integrity.js';
import { assessmentMarkdown, assessmentViewData } from '../src/decision-assessment.js';

const facts = [
  { metric: 'starting_capital', value: 1_000_000, unit: 'INR' },
  { metric: 'monthly_fixed_expenses', value: 120_000, unit: 'INR' },
  { metric: 'decision_horizon', value: 6, unit: 'months' },
];
const requirement = { id: 'reserve', label: 'Minimum reserve', metric: 'cash_reserve', value: 200_000, unit: 'INR', kind: 'hard', operator: '>=', month: 6 };
const projection = { metric: 'cash_reserve', value: 190_000, unit: 'INR', month: 6, basis: 'Assumes the listed gross receipts and additional spending through close.' };
const ledger = {
  unit: 'INR', month: 6, recognizedRevenue: 300_000, cashReceipts: 30_000, additionalExpenses: 140_000,
  fundingReceived: 0, debtProceeds: 30_000, debtRepayments: 10_000,
  basis: 'Assumes the outstanding invoices stay unpaid and recorded debt payments fall before close.',
};

function checked(cashFlows, projections = [projection], supplied = facts, integrityVersion = 7) {
  return evaluateDecision({ integrityVersion, measures: { facts: supplied, requirements: [requirement] } }, {
    revision: { strategies: [{ id: 'pilot', title: 'Pilot', description: 'Phase the expenses.', rationale: 'Learn before expansion.', cashFlows, projections }] },
    judge: { recommendedStrategyId: 'pilot' },
  });
}

test('cash identity uses receipts, investment and debt flows separately from recognized revenue', () => {
  const result = checked([ledger]);
  const monthSix = result.fixedCash.periods.at(-1);
  assert.deepEqual(monthSix, { month: 6, fixedExpenses: 720_000, remainingCapital: 280_000, additionalSpendingCapacity: 80_000 });
  const path = result.strategies[0];
  assert.equal(path.cashFlows[0].endingCash, 190_000);
  assert.equal(path.cashFlows[0].recognizedRevenue, 300_000);
  assert.equal(path.checks[0].status, 'violated');
  assert.equal(result.recommendation.status, 'conditional');
  assert.match(assessmentMarkdown(assessmentViewData(result, (id) => id)), /ending cash 190,000 INR · recognized revenue 300,000 INR, tracked separately/);
});

test('missing receipts, unknown amounts and contradictory projections never pass a reserve check', () => {
  for (const rows of [[], [{ ...ledger, cashReceipts: undefined }], [{ ...ledger, unit: 'USD' }],
    [{ ...ledger, month: 7 }], [ledger, { ...ledger, cashReceipts: 40_000 }]]) {
    const assessment = checked(rows);
    assert.equal(assessment.strategies[0].checks[0].status, 'unknown');
    assert.ok(assessment.findings.some(({ code }) => code === 'cash_flow_unreconciled'));
  }
  const disagree = checked([ledger], [{ ...projection, value: 200_000 }]);
  assert.equal(disagree.strategies[0].cashFlows[0].endingCash, 190_000);
  assert.equal(disagree.strategies[0].cashFlows[0].status, 'conflicting');
  assert.equal(disagree.strategies[0].checks[0].status, 'unknown');
  const conflict = checked([ledger], [projection], [...facts, { month: 6, metric: 'cash_receipts', unit: 'INR', value: 40_000 }]);
  assert.equal(conflict.strategies[0].checks[0].status, 'unknown');
});

test('complete supplied flows compute a value independently of model projections', () => {
  const movements = { cash_receipts: 30_000, additional_expenses: 140_000, funding_received: 0, debt_proceeds: 30_000, debt_repayments: 10_000 };
  const supplied = [...facts, ...Object.entries(movements).map(([metric, value]) => ({ metric, value, unit: 'INR', month: 6 }))];
  const computed = checked([], [], supplied).strategies[0];
  assert.deepEqual(computed.checks[0], { requirementId: 'reserve', status: 'violated', value: 190_000, source: 'computed' });
  assert.equal(checked([], [projection], facts, 6).strategies[0].checks[0].status, 'violated');
  const unrelated = evaluateDecision({ integrityVersion: 7 }, { strategist: { strategies: [{ id: 'pilot', title: 'Pilot' }] } });
  assert.equal(unrelated.strategies[0].cashFlows, undefined);
  assert.equal(unrelated.fixedCash, null);
});
