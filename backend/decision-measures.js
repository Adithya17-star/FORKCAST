const numberWords = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const monthNumber = `(?:[1-9]\\d{0,2}|${numberWords.slice(1).join('|')})`;
const currency = '(?:INR|USD|EUR|GBP|₹|\\$|€|£)';
const amount = '-?(?:\\d{1,3}(?:,\\d{3})+|\\d{1,2}(?:,\\d{2})+,\\d{3}|\\d+)(?:\\.\\d+)?';
const money = new RegExp(`(?<![a-z\\d])(${currency})\\s*(${amount})(?![a-z\\d,]|\\.\\d|\\s*(?:million|billion|thousand|lakhs?|crores?)\\b)|(?<![a-z\\d,.])(${amount})\\s*(${currency})(?![a-z])`, 'gi');
const cashLabel = /\b(?:(?:minimum|ending|projected|revised)\s+)*(?:cash reserves?|ending cash)\b/i;
const revenueLabel = /\bmonthly\s+revenue\b/i;
const splitLines = (value = '') => value.split(/\n|;|(?<=[.!?])\s+/).map((line) => line.trim()).filter(Boolean);
const monthValue = (value) => Number(value) || numberWords.indexOf(value.toLowerCase());
const validMonth = (value) => Number.isInteger(value) && value > 0 && value <= 600;

export const measureKey = ({ metric, unit, month }) => JSON.stringify([metric, unit, month ?? null]);
export const metricLabel = (metric) => metric.replaceAll('_', ' ');

export function currencyValues(line) {
  return [...line.matchAll(money)].map(([, prefix, first, second, suffix]) => ({
    unit: ({ '₹': 'INR', '€': 'EUR', '£': 'GBP' })[prefix || suffix] ?? (prefix || suffix).toUpperCase(),
    value: Number((first || second).replaceAll(',', '')),
  })).filter(({ unit, value }) => unit !== '$' && Number.isFinite(value) && Math.abs(value) <= 1e12);
}

export function asOfMonth(line) {
  const matches = [...line.matchAll(new RegExp(`\\bmonth\\s+(${monthNumber})\\b|\\b(?:after|at the end of)\\s+(${monthNumber})\\s+months?\\b`, 'gi'))];
  const values = [...new Set(matches.map(([, ordinal, elapsed]) => monthValue(ordinal || elapsed)))];
  return values.length === 1 && validMonth(values[0]) ? values[0] : undefined;
}

/** Read only bounded financial expressions. Ambiguous units, periods and ranges stay unparsed. */
export function financialMeasurement(line, horizon) {
  const cash = cashLabel.test(line);
  const revenue = revenueLabel.test(line);
  if (cash === revenue || /\b(?:between|range|or|approximately|roughly|about)\b|\d\s*[-–]\s*\d/i.test(line)) return null;
  const values = currencyValues(line);
  if (values.length !== 1) return null;
  const hasPeriod = /\bmonth\s+\w+|\b(?:after|at the end of)\b/i.test(line);
  const atEnd = /\bending\b|\bat (?:the )?end(?: of (?:the )?(?:decision|period|horizon))?(?:[.!?]|$)/i.test(line);
  const month = asOfMonth(line) ?? (!hasPeriod && cash && atEnd ? horizon : undefined);
  return { metric: cash ? 'cash_reserve' : 'monthly_revenue', ...values[0], ...(month ? { month } : {}) };
}

export function financialFacts(input) {
  const entries = [];
  for (const line of [...splitLines(input.context), ...splitLines(input.question)]) {
    const horizon = line.match(new RegExp(`^(?:[-*]\\s*)?(?:decision\\s+)?horizon\\s*:?\\s*(${monthNumber})\\s+months?\\.?$`, 'i'));
    if (horizon && validMonth(monthValue(horizon[1]))) entries.push({ metric: 'decision_horizon', unit: 'months', value: monthValue(horizon[1]) });
    const starting = /^(?:[-*]\s*)?starting\s+capital\b/i.test(line);
    const fixed = /^(?:[-*]\s*)?monthly\s+fixed\s+(?:operating\s+)?(?:expenses|costs)\b/i.test(line);
    if ((!starting && !fixed) || /\b(?:between|or|about|roughly|approximately)\b|\d\s*[-–]\s*\d/i.test(line)) continue;
    const values = currencyValues(line);
    if (values.length === 1 && values[0].value >= 0) entries.push({
      metric: starting ? 'starting_capital' : 'monthly_fixed_expenses', ...values[0],
    });
  }
  return entries;
}

function uniqueValue(entries) {
  return entries.length && entries.every((item) => item.value === entries[0].value && measureKey(item) === measureKey(entries[0])) ? entries[0] : null;
}

export function decisionMeasures(input) {
  const facts = [...(input.measures?.facts ?? []), ...financialFacts(input)];
  const horizon = uniqueValue(facts.filter((fact) => fact.metric === 'decision_horizon' && fact.unit === 'months' && fact.month === undefined))?.value;
  const validHorizon = validMonth(horizon) ? horizon : undefined;
  const requirements = (input.measures?.requirements ?? []).map((item) => ({ ...item, scope: item.scope ?? 'strategy', source: 'supplied' }));
  const unmeasured = [];
  const notes = [
    ...(input.constraints ?? []).map((label) => ({ label, kind: 'hard' })),
    ...splitLines(input.objectives).map((label) => ({ label, kind: 'objective' })),
    ...[...splitLines(input.context), ...splitLines(input.question)].flatMap((label) => {
      if (/^(?:[-*]\s*)?(?:(?:minimum|maximum)\s+(?:ending\s+)?cash\b|no\s+(?:additional\s+)?(?:debt|external funding)\b)/i.test(label)) return [{ label, kind: 'hard' }];
      if (/^(?:[-*]\s*)?target\s+monthly\s+revenue\b/i.test(label)) return [{ label, kind: 'objective' }];
      return [];
    }),
  ];
  for (const { label, kind } of notes) {
    const cleaned = label.replace(/^[-*]\s*/, '').replace(/\.$/, '').trim();
    const measure = financialMeasurement(cleaned, validHorizon);
    const min = /\b(?:minimum|at least|no less than|target)\b/i.test(cleaned);
    const max = /\b(?:maximum|at most|no more than)\b/i.test(cleaned);
    if (measure?.month && min !== max) {
      const operator = min ? '>=' : '<=';
      if (!requirements.some((item) => item.kind === kind && item.scope === 'strategy' && item.operator === operator && item.value === measure.value && measureKey(item) === measureKey(measure))) {
        let index = requirements.length + 1;
        while (requirements.some((item) => item.id === `text_${index}`)) index += 1;
        requirements.push({ ...measure, id: `text_${index}`, label: cleaned, operator, kind, scope: 'strategy', source: 'supplied' });
      }
    } else if (!requirements.some((item) => item.kind === kind && item.label.toLowerCase() === cleaned.toLowerCase()) &&
        !unmeasured.some((item) => item.kind === kind && item.label === cleaned)) {
      unmeasured.push({ label: cleaned, kind });
    }
  }
  return { facts: [...new Map(facts.map((fact) => [JSON.stringify([measureKey(fact), fact.value]), { ...fact, source: 'supplied' }])).values()], requirements, unmeasured, horizon: validHorizon ?? null };
}

/** Fixed-cost sensitivity only. Missing or conflicted facts leave the result unknown. */
export function fixedCashBaseline({ facts, requirements, horizon }, requestedMonths = [Math.ceil(horizon / 2), horizon]) {
  const starting = uniqueValue(facts.filter((fact) => fact.metric === 'starting_capital' && fact.month === undefined));
  const fixed = uniqueValue(facts.filter((fact) => fact.metric === 'monthly_fixed_expenses' && fact.month === undefined));
  const applicable = Boolean(horizon || starting || fixed || facts.some(({ metric }) => ['starting_capital', 'monthly_fixed_expenses', 'decision_horizon'].includes(metric)));
  if (!applicable) return null;
  const fixedKnown = fixed && fixed.value >= 0;
  const inputsKnown = starting && fixedKnown && starting.unit === fixed.unit && starting.value >= 0;
  const reserve = requirements.filter((item) => item.kind === 'hard' && item.scope === 'strategy' && item.metric === 'cash_reserve' && item.month === horizon && item.unit === starting?.unit && item.operator === '>=');
  const minimum = reserve.length ? Math.max(...reserve.map((item) => item.value)) : null;
  const periods = [...new Set(requestedMonths.filter(validMonth))].map((month) => ({
    month,
    fixedExpenses: fixedKnown ? fixed.value * month : null,
    remainingCapital: inputsKnown ? starting.value - fixed.value * month : null,
    additionalSpendingCapacity: inputsKnown && month === horizon && minimum !== null ? starting.value - fixed.value * month - minimum : null,
  }));
  return { source: 'computed', unit: fixed?.unit ?? starting?.unit ?? null, horizon, periods };
}
