import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate, checkArithmetic } from '../backend/decision-calculations.js';
import { evaluateDecision, judgeComplianceIssues } from '../backend/decision-integrity.js';
import { reconcileProjections } from '../backend/projection-evidence.js';
import { scenarioDetailIssues } from '../backend/validation.js';
import { assessmentMarkdown, assessmentViewData } from '../src/decision-assessment.js';

const input = {
  integrityVersion: 5,
  context: 'Starting capital: INR 1,000,000.\nMonthly fixed operating expenses: INR 120,000.\nDecision horizon: six months.',
  constraints: ['Minimum ending cash reserve: INR 200,000'],
  objectives: 'Target monthly revenue by month six: INR 200,000.',
};
const cash = { metric: 'cash_reserve', unit: 'INR', month: 6, value: 200_000, basis: 'Assumes existing customers renew and all planned supplier payments clear on schedule.' };
const path = { id: 'consult', title: 'Consulting service strategy', description: 'Focus on retaining existing customers.' };
const outcome = (data) => ({ strategyId: path.id, outcome: 'Existing customers renew their consulting agreements.', assumptions: ['Existing retainers renew this quarter.'], consequences: [], earlyWarnings: ['A renewal deadline passes without a signature.'], ...data });
const scenario = (item) => ({ type: 'pessimistic', outcome: 'Several contract renewals slip and delay new receipts.', strategyOutcomes: [item] });
const evaluate = (projections, item, judge) => evaluateDecision(input, {
  strategist: { strategies: [{ ...path, projections }] },
  ...(item ? { simulator: { scenarios: [scenario(item)] } } : {}),
  ...(judge ? { judge: { recommendedStrategyId: path.id, ...judge } } : {}),
});

test('target restatements and unsupported bases cannot establish satisfaction', () => {
  for (const basis of ['Minimum cash reserve requirement', 'Targeted cash milestone', 'Model estimate', 'Projected cash equals the minimum because the goal calls for it']) {
    const assessment = evaluate([{ ...cash, basis }]);
    assert.equal(assessment.strategies[0].checks[0].status, 'unknown', basis);
    assert.equal(assessment.noFullyCompliant, true, basis);
    assert.ok(assessment.findings.some(({ code }) => ['target_as_projection', 'unsupported_projection'].includes(code)));
  }
  const supported = evaluate([cash]);
  assert.equal(supported.strategies[0].checks[0].status, 'satisfied');
  assert.equal(supported.strategies[0].checks[0].source, 'model_estimate');
  assert.equal(supported.requirements[0].source, 'supplied');
});

test('scenario prose alone preserves the amount and leaves the check unknown', () => {
  const assessment = evaluate([], outcome({ outcome: 'Delayed renewals reduce cash reserves to INR 150,000 by month six.' }));
  const result = assessment.strategies[0].scenarios[0];
  assert.equal(result.estimates[0].value, 150_000);
  assert.equal(result.estimates[0].evidence, 'narrative_only');
  assert.equal(result.checks[0].status, 'unknown');
  assert.ok(assessment.findings.some(({ code }) => code === 'narrative_measurement_unmatched'));
});

test('scenario measurements require a matching value, currency and month', () => {
  const forecast = { ...cash, value: 150_000 };
  const matching = evaluate([], outcome({ outcome: 'Delayed renewals reduce cash reserves to INR 150,000 by month six.', projections: [forecast] }));
  assert.equal(matching.strategies[0].scenarios[0].checks[0].status, 'violated');
  for (const [label, statement] of [
    ['amount', 'Delayed renewals reduce cash reserves to INR 160,000 by month six.'],
    ['currency', 'Delayed renewals reduce cash reserves to USD 150,000 by month six.'],
    ['month', 'Delayed renewals reduce cash reserves to INR 150,000 by month four.'],
    ['missing month', 'Delayed renewals result in cash reserves of INR 150,000.'],
    ['missing currency', 'Cash reserves of 150,000 remain by month six after delayed renewals.'],
  ]) {
    const assessed = evaluate([], outcome({ outcome: statement, projections: [forecast] }));
    assert.equal(assessed.strategies[0].scenarios[0].checks[0].status, 'unknown', label);
    assert.ok(assessed.findings.some(({ code }) => ['narrative_projection_conflict', 'narrative_measurement_unmatched'].includes(code)), label);
  }
});

test('a revenue target month does not establish the timing of a separate cash amount', () => {
  const { entries } = reconcileProjections([], [
    'Misses the INR 200,000 monthly revenue target by month six, resulting in a cash reserve of INR 150,000.',
  ]);
  assert.deepEqual(entries.map(({ metric, value, month }) => [metric, value, month]), [['cash_reserve', 150_000, undefined]]);
});

test('structured and bounded prose arithmetic are checked without verifying financial assumptions', () => {
  const rows = checkArithmetic([
    { operation: 'multiply', operands: [120_000, 6], result: 720_000, unit: 'INR' },
    { operation: 'divide', operands: [120_000, 0], result: 30, unit: 'INR' },
  ], ['The claimed deficit is calculated as (INR 1,000,000 - (INR 120,000 * 6)) - INR 200,000 = INR 280,000, with revenue uncertain.']);
  assert.deepEqual(rows.map(({ status, computed }) => [status, computed]), [['correct', 720_000], ['unverified', null], ['incorrect', 80_000]]);
  assert.equal(calculate('power', 2, 6), null);
  assert.equal(checkArithmetic([], ['INR 400 - USD 120 = INR 280'])[0].status, 'unverified');
  const checked = evaluateDecision(input, { strategist: { strategies: [path] }, devilsAdvocate: { challenges: [{
    challengeId: 'challenge-01', strategyId: path.id, weakness: 'A slow market may delay renewals.',
    failureCondition: 'The spending model states INR 400 - INR 120 = INR 300.',
    counterargument: 'Renewals remain plausible.', mitigation: 'Track deposits against actual costs.',
  }] } });
  assert.ok(checked.findings.some(({ code }) => code === 'incorrect_arithmetic'));
  assert.match(assessmentMarkdown(assessmentViewData(checked, String)), /claimed 300 INR, computed 280 INR/);
  assert.ok(judgeComplianceIssues({ alternatives: [{ strategyId: path.id, whyNot: 'The plan requires INR 240,000 additional cash.' }] }, checked, 'another').length);
  assert.deepEqual(judgeComplianceIssues({ riskAnalysis: [{ risk: 'The cash shortfall of INR 240,000 is an unverified hypothesis.' }] }, checked, path.id), []);
});

test('scenario titles and empty details fail while an explicit unknown can be recorded', () => {
  const incomplete = { ...scenario(outcome({ outcome: path.title, assumptions: [], earlyWarnings: [] })), outcome: 'pessimistic_scenario' };
  const issues = scenarioDetailIssues(incomplete, [path]);
  assert.equal(issues.length, 4);
  const repaired = scenario(outcome({ assumptions: ['Unknown: customer renewal dates are unavailable.'] }));
  assert.deepEqual(scenarioDetailIssues(repaired, [path]), []);
});

test('scenario outcomes accept short changes and concrete title continuations', () => {
  const check = (text) => scenarioDetailIssues({ ...scenario(outcome({})), outcome: text }, [path]);
  for (const sentence of [
    'Demand falls sharply.',
    'Cash runs out.',
    'Clients sign contracts.',
    'Orders rebound.',
    'Pilots convert.',
    'Suppliers are fully booked.',
    'Customers renew, so the pilot expands.',
    `${path.title}: Clients sign new consulting contracts.`,
    'Pessimistic scenario for the startup: Late receipts leave less cash for operating expenses.',
    `${path.title} — Renewals lag.`,
  ]) assert.deepEqual(check(sentence), [], sentence);
  for (const label of ['', 'TBD', path.title, 'The team does some things.', 'Things improve.', 'Pessimistic scenario', 'Pessimistic scenario for consulting', 'Pessimistic scenario: Unknown.']) {
    assert.match(check(label)[0], /output\.outcome must describe/, label);
  }
});

test('Judge summary, recommendation, risks and alternatives cannot upgrade an unknown estimate', () => {
  const assessment = evaluate([], undefined, {});
  const issue = (output) => judgeComplianceIssues(output, assessment, path.id);
  const unqualified = 'Consulting can proceed, maintaining a minimum cash reserve of INR 200,000 by month six.';
  assert.ok(issue({ executiveSummary: unqualified }).length);
  assert.ok(issue({ recommendation: 'Adopt the consulting strategy immediately.' }).length);
  assert.ok(issue({ riskAnalysis: [{ risk: unqualified, mitigation: 'Monitor upcoming renewals weekly.' }] }).length);
  assert.ok(issue({ alternatives: [{ strategyId: path.id, whyNot: unqualified }] }).length);
  assert.ok(issue({ executiveSummary: 'The scenario projects cash reserves of INR 200,000 by month six.' }).length);
  assert.deepEqual(issue({ recommendation: 'Adopt consulting only after verifying the month-six cash reserve.' }), []);
  const supported = evaluate([cash]);
  assert.deepEqual(judgeComplianceIssues({ executiveSummary: 'The model projects cash reserves of INR 200,000 by month six.' }, supported, path.id), []);
});

test('version 4 replays the recorded assessment rules without new fields', () => {
  const projections = [{ ...cash, basis: 'Minimum cash reserve requirement' }];
  const outputs = { strategist: { strategies: [{ ...path, projections }] } };
  const historic = evaluateDecision({ ...input, integrityVersion: 4 }, outputs);
  assert.equal(historic.version, undefined);
  assert.equal(historic.strategies[0].checks[0].status, 'satisfied');
  assert.equal(evaluateDecision(input, outputs).strategies[0].checks[0].status, 'unknown');
});
