import { cashMovements } from './cash-flow.js';
import { decisionMeasures } from './decision-measures.js';
import { canonicalMetric, canonicalUnit } from './requirement-normalization.js';

const monetaryMetrics = new Set(['starting_capital', 'monthly_fixed_expenses', 'cash_reserve', 'monthly_revenue',
  'recognized_revenue', ...Object.values(cashMovements)]);
const currencyCodes = new Set(Intl.supportedValuesOf('currency'));
const recognizedCurrency = (unit) => currencyCodes.has(canonicalUnit(unit)?.toUpperCase());

export function measurementCurrencyWarnings(input) {
  const groups = [input.measures?.facts ?? [], input.measures?.requirements ?? []];
  if (!groups.some((items) => items.some(({ metric, unit }) => monetaryMetrics.has(canonicalMetric(metric)) && unit && !recognizedCurrency(unit)))) return [];
  const normalized = decisionMeasures({ ...input, integrityVersion: 7 });
  const evidence = [...normalized.facts, ...normalized.requirements].filter(({ metric, unit }) => monetaryMetrics.has(metric) && recognizedCurrency(unit));
  return groups.flatMap((items, group) => items.flatMap((row, index) => {
    const metric = canonicalMetric(row.metric);
    if (!monetaryMetrics.has(metric) || !row.unit || recognizedCurrency(row.unit)) return [];
    const sameMeasure = evidence.filter((entry) => entry.metric === metric && entry.value === row.value && entry.month === row.month);
    const units = [...new Set((sameMeasure.length ? sameMeasure : evidence).map(({ unit }) => unit.toUpperCase()))];
    if (units.length !== 1) return [];
    return [{ group: group === 0 ? 'facts' : 'requirements', index, unit: row.unit, suggestedUnit: units[0] }];
  }));
}
