import { cashMovements, reconcileCashFlow } from '../backend/cash-flow.js';
import { assessRequirement } from '../backend/decision-integrity.js';
import { measureKey } from '../backend/decision-measures.js';
import { targetDifference } from '../backend/judge-requirements.js';

const cashMetrics = { ...cashMovements, recognizedRevenue: 'recognized_revenue' };
const fixedKeys = ['starting_capital', 'monthly_fixed_expenses'];
const financialMetrics = new Set(['cash_reserve', ...fixedKeys, ...Object.values(cashMetrics)]);
const isAmount = (value) => Number.isFinite(value) && Math.abs(value) <= 1e12;
const isMonth = (value) => Number.isInteger(value) && value >= 1 && value <= 600;
const unknown = (reason) => ({ status: 'unknown', value: null, reason });
const sameMonth = (a, b) => (a ?? null) === (b ?? null);

function recordedValue(values) {
  return values.length && values.every((value) => value === values[0]) && isAmount(values[0]) ? values[0] : null;
}

export function whatIfEvidence(record, strategyId, scenarioType) {
  const { assessment } = record;
  if (!assessment) return null;
  const strategy = assessment.strategies.find((item) => item.strategyId === strategyId);
  const scenario = strategy?.scenarios.find((item) => item.type === scenarioType);
  const base = scenario ?? strategy;
  const revised = record.stages?.revision?.output?.strategies ?? record.report?.revisedStrategies;
  const rawScenarios = record.stages?.simulator?.output?.scenarios ?? record.report?.scenarioAnalysis?.scenarios;
  const raw = scenario ? rawScenarios?.find(({ type }) => type === scenarioType)?.strategyOutcomes?.find((item) => item.strategyId === strategyId)
    : revised?.find(({ id }) => id === strategyId);
  const facts = assessment.facts;
  const requirements = assessment.requirements;
  const cashRows = raw?.cashFlows ?? base?.cashFlows?.filter(({ status }) => status === 'reconciled') ?? [];
  const horizon = recordedValue(facts.filter(({ metric, unit, month }) => metric === 'decision_horizon' && unit === 'months' && month == null).map(({ value }) => value));
  const units = [...new Set([...facts, ...requirements].filter(({ metric }) => financialMetrics.has(metric)).map(({ unit }) => unit)
    .concat(cashRows.map(({ unit }) => unit)))].sort();
  return { requirements, facts, cashRows, units, horizon: isMonth(horizon) ? horizon : null,
    recordedCash: base?.cashFlows ?? [], strategyChecks: base?.checks ?? [], baselineChecks: assessment.baselineChecks ?? [] };
}

export function whatIfResult(evidence, input = {}, unit = evidence.units[0]) {
  const { requirements, facts, cashRows, recordedCash } = evidence;
  const horizon = isMonth(input.horizon) ? input.horizon : evidence.horizon;
  const originalMonth = evidence.horizon ?? requirements.find((row) => row.metric === 'cash_reserve' && row.unit === unit && row.month)?.month
    ?? cashRows.find((row) => row.unit === unit)?.month ?? null;
  const month = horizon ?? originalMonth;
  const horizonChanged = horizon !== evidence.horizon;
  const edits = input.cash ?? {};
  const makeInput = (key, original, replacement, scopeMonth) => ({
    key, original, value: isAmount(replacement) && replacement >= 0 ? replacement : original, month: scopeMonth ?? null,
  });
  const fixed = unit ? fixedKeys.map((metric) => makeInput(metric, recordedValue(facts
    .filter((fact) => fact.metric === metric && fact.unit === unit && fact.month == null).map(({ value }) => value)), edits[metric])) : [];
  const cumulative = unit ? Object.entries(cashMetrics).map(([field, metric]) => {
    const values = facts.filter((fact) => fact.metric === metric && fact.unit === unit && sameMonth(fact.month, month)).map(({ value }) => value);
    const rows = cashRows.filter((row) => row.unit.toUpperCase() === unit.toUpperCase() && row.month === month);
    if (rows.length === 1 && isAmount(rows[0][field])) values.push(rows[0][field]);
    const key = `${metric}:${month}`;
    return { ...makeInput(key, rows.length > 1 ? null : recordedValue(values), edits[key], month), metric };
  }) : [];
  const cashInputs = [...fixed, ...cumulative];
  const startingOrMovementChanged = cashInputs.some(({ key, value, original }) => key !== `recognized_revenue:${month}` && value !== original);
  const cashChanged = horizonChanged || startingOrMovementChanged;
  const cashFacts = cashInputs.filter(({ value }) => value !== null).map((item) => ({
    metric: item.metric ?? item.key, unit, value: item.value, ...(item.month ? { month: item.month } : {}),
  }));
  const cashEntries = [];
  const recomputed = unit && month ? reconcileCashFlow({
    facts: cashFacts, horizon, rows: [], entries: cashEntries,
    requirements: [{ metric: 'cash_reserve', unit, month, scope: 'strategy' }],
  }, () => {})[0] : null;
  const originalCash = recordedCash.find((row) => row.unit === unit && row.month === originalMonth) ?? null;

  const checks = requirements.map((requirement) => {
    const scope = requirement.scope === 'baseline' ? 'baseline' : 'strategy';
    const original = (scope === 'baseline' ? evidence.baselineChecks : evidence.strategyChecks)
      .find(({ requirementId }) => requirementId === requirement.id) ?? unknown('No recorded assessment for this scope.');
    const target = isAmount(input.targets?.[requirement.id]) ? input.targets[requirement.id] : requirement.value;
    const threshold = { ...requirement, value: target };
    const measurementKey = `${scope}:${measureKey(requirement)}`;
    const cashReserve = scope === 'strategy' && requirement.metric === 'cash_reserve';
    const entered = cashReserve ? undefined : input.measurements?.[measurementKey];
    const replace = isAmount(entered);
    const pastHorizon = horizonChanged && requirement.month > horizon;
    let modified = original;
    if (pastHorizon) modified = unknown('The requirement month is beyond the hypothetical horizon.');
    else if (cashReserve && cashChanged && unit === requirement.unit) {
      modified = requirement.month !== month
        ? unknown('The hypothetical ledger does not cover this requirement month.')
        : cashEntries.length ? assessRequirement(cashEntries, threshold)
          : unknown(recomputed?.reason ?? 'A cash flow for this period is needed.');
    } else if (replace || target !== requirement.value) {
      const value = replace ? entered : original.value;
      modified = value == null ? original : assessRequirement([{ ...requirement, value, source: replace ? 'hypothetical' : original.source }], threshold);
    }
    return { requirement, target, measurementKey, cashReserve, original, modified, replaced: replace,
      originalDifference: targetDifference(requirement, original), difference: targetDifference(threshold, modified) };
  });
  return { horizon, month, originalMonth, cashInputs, originalCash, cash: recomputed, checks,
    recognizedRevenue: cumulative.find(({ metric }) => metric === 'recognized_revenue')?.value ?? null };
}
