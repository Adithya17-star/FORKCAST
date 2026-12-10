import test from 'node:test';
import assert from 'node:assert/strict';
import { currencyValues, decisionMeasures } from '../backend/decision-measures.js';
import { evaluateDecision } from '../backend/decision-integrity.js';
import { reconcileProjections } from '../backend/projection-evidence.js';
import { assessmentMarkdown, assessmentViewData } from '../src/decision-assessment.js';

const reserve = { id: 'reserve', label: 'Reserve floor', metric: 'cash_reserve', kind: 'hard', operator: '>=', unit: 'INR', month: 6, value: 200_000 };
const v7 = { integrityVersion: 7, context: 'Decision horizon: six months.\nStarting capital: ₹10 lakh\nMonthly fixed expenses: INR 1.2 lakh', measures: { requirements: [reserve] } };

test('equivalent INR notation, metric aliases and periods match one supplied requirement with provenance', () => {
  const constraints = [
    'Minimum ending cash reserve: ₹2 lakh',
    'Closing cash at month-six ≥ INR 2,00,000',
    'Ending cash after six months is greater than or equal to 0.02 crore INR',
    'INR 2 lakh ≤ the closing cash at month six',
  ];
  const assessment = evaluateDecision({ ...v7, constraints });
  assert.equal(assessment.requirements.length, 1);
  assert.equal(assessment.unmeasured.length, 0);
  assert.deepEqual(assessment.requirements[0].originalWording, constraints);
  assert.equal(assessment.fixedCash.periods.at(-1).additionalSpendingCapacity, 80_000);
  assert.match(assessmentMarkdown(assessmentViewData(assessment, (id) => id)), /Minimum ending cash reserve: ₹2 lakh/);
  assert.equal(decisionMeasures({ ...v7, integrityVersion: 6, constraints }).unmeasured[0].label, constraints[0]);
});

test('different thresholds, operators, currencies, or periods remain independent', () => {
  const constraints = [
    'Minimum ending cash reserve at month six: INR 2.1 lakh',
    'Cash reserve > INR 2,00,000 by month 6',
    'Minimum cash reserve at month three: INR 2 lakh',
    'Maximum cash balance at month six: EUR 200,000',
    'Closing cash at month six exactly INR 2,00,000',
  ];
  const measures = decisionMeasures({ ...v7, constraints });
  assert.deepEqual(measures.requirements.map(({ value, operator, unit, month }) => [value, operator, unit, month]), [
    [200_000, '>=', 'INR', 6], [210_000, '>=', 'INR', 6], [200_000, '>', 'INR', 6],
    [200_000, '>=', 'INR', 3], [200_000, '<=', 'EUR', 6], [200_000, '=', 'INR', 6],
  ]);
});

test('ambiguous clauses stay unknown and compound text keeps the separate obligations', () => {
  const compound = 'Minimum ending cash reserve: ₹2 lakh, retain all four employees and avoid debt.';
  const constraints = [compound, 'Cash reserve INR 200,000 at month six', 'Minimum cash balance INR 200,000',
    'Minimum ending cash reserve 2 lakh', 'Minimum ending cash reserve $200,000',
    'Minimum cash reserve in months three and six: INR 200,000',
    'Minimum ending cash reserve INR 2 lakh if new financing is approved',
    'Minimum ending cash reserve ₹2 lakh and customer retention'];
  const measures = decisionMeasures({ ...v7, constraints });
  assert.equal(measures.requirements.length, 1);
  assert.deepEqual(measures.requirements[0].originalWording, [compound]);
  assert.deepEqual(measures.unmeasured.map(({ label }) => label), ['retain all four employees', 'avoid debt', ...constraints.slice(1)]);
  assert.deepEqual(measures.unmeasured[0].originalWording, [compound]);
  assert.deepEqual(currencyValues('INR 12,34 and 1.5 lakh USD and $20', true), []);
});

test('normalized scenario prose must agree with its typed amount and units', () => {
  const projection = { metric: 'ending_cash', unit: 'inr', month: 6, value: 190_000, basis: 'Assumes invoices settle after the fixed monthly review.' };
  const matching = reconcileProjections([projection], ['Ending cash is ₹1.9 lakh at month-six.'], true);
  assert.equal(matching.entries[0].evidence, 'supported');
  assert.equal(matching.findings.length, 0);
  const contrary = reconcileProjections([projection], ['Ending cash is ₹2 lakh at month-six.'], true);
  assert.equal(contrary.entries[0].evidence, 'conflicting');
});
