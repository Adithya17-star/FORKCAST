import { fixedCashBaseline } from './decision-measures.js';
import { projectionEvidence } from './projection-evidence.js';
import { canonicalUnit } from './requirement-normalization.js';

export const cashMovements = {
  cashReceipts: 'cash_receipts',
  additionalExpenses: 'additional_expenses',
  fundingReceived: 'funding_received',
  debtProceeds: 'debt_proceeds',
  debtRepayments: 'debt_repayments',
};

export const cashFlowPrompt = 'Use optional cashFlows for cash reserve estimates. Each row is cumulative from the start through month, in one currency. Distinguish recognizedRevenue from cashReceipts. Exclude fixed operating expenses from additionalExpenses. Include fundingReceived, debtProceeds and debtRepayments separately. Omit unknown amounts, including unknown zeroes, and state the evidence or assumption in basis. Compute no ending reserve from recognized revenue alone.';

export function hasCashFlowScope(assessment) {
  return assessment?.requirements.some(({ metric }) => metric === 'cash_reserve') ||
    assessment?.facts.some(({ metric }) => ['starting_capital', 'monthly_fixed_expenses', ...Object.values(cashMovements)].includes(metric));
}

const key = ({ unit, month }) => JSON.stringify([unit, month ?? null]);
const validAmount = (value) => Number.isFinite(value) && value >= 0 && value <= 1e12;
const equal = (a, b) => Math.abs(a - b) <= Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b)) * 4;

function cashTotal(terms) {
  const parts = terms.map(([value, multiplier = 1]) => {
    const [coefficient, exponent] = value.toExponential().split('e');
    const digits = coefficient.split('.')[1]?.length ?? 0;
    return { integer: BigInt(coefficient.replace('.', '')) * BigInt(multiplier), power: Number(exponent) - digits };
  });
  const power = Math.min(...parts.map((part) => part.power));
  const sum = parts.reduce((total, part) => total + part.integer * 10n ** BigInt(part.power - power), 0n);
  return Number(`${sum}e${power}`);
}

function checkPeriod(period, rows, facts, horizon) {
  const { month, unit } = period;
  const details = { unit, month: month ?? null, status: 'unknown', endingCash: null };
  if (!month || (horizon && month > horizon)) return { ...details, reason: 'Use an explicit month within the decision horizon.' };
  if (rows.length > 1) return { ...details, status: 'conflicting', reason: 'More than one cash-flow row covers this period and currency.' };
  const row = rows[0];
  const baseline = fixedCashBaseline({ facts, requirements: [], horizon }, [month]);
  const fixed = baseline?.unit === unit ? baseline.periods[0] : null;
  if (fixed?.remainingCapital == null) return { ...details, reason: 'Starting capital and monthly fixed costs are needed in the same currency.' };

  const amounts = {};
  const missing = [];
  let modeled = false;
  for (const [field, metric] of [...Object.entries(cashMovements), ['recognizedRevenue', 'recognized_revenue']]) {
    const supplied = facts.filter((fact) => fact.metric === metric && key(fact) === key(period)).map((fact) => fact.value);
    if (supplied.some((value) => value !== supplied[0]) || (supplied.length && row?.[field] !== undefined && row[field] !== supplied[0])) {
      return { ...details, status: 'conflicting', reason: `The cash-flow row conflicts with supplied ${metric.replaceAll('_', ' ')}.` };
    }
    const value = supplied[0] ?? row?.[field];
    if (!validAmount(value)) {
      if (field !== 'recognizedRevenue') missing.push(metric.replaceAll('_', ' '));
      continue;
    }
    amounts[field] = value;
    if (!supplied.length && field !== 'recognizedRevenue') modeled = true;
  }
  if (missing.length) return { ...details, ...amounts, reason: `Missing cumulative amounts for ${missing.join(', ')}.` };
  if (modeled && projectionEvidence({ basis: row.basis }).evidence !== 'supported') {
    return { ...details, ...amounts, reason: 'Modeled cash movements need a specific supporting assumption.' };
  }
  const { cashReceipts, additionalExpenses, fundingReceived, debtProceeds, debtRepayments } = amounts;
  const startingCapital = facts.find(({ metric, month: period }) => metric === 'starting_capital' && period === undefined).value;
  const monthlyFixed = facts.find(({ metric, month: period }) => metric === 'monthly_fixed_expenses' && period === undefined).value;
  const endingCash = cashTotal([[startingCapital], [monthlyFixed, -month], [cashReceipts], [fundingReceived], [debtProceeds], [additionalExpenses, -1], [debtRepayments, -1]]);
  if (!Number.isFinite(endingCash) || Math.abs(endingCash) > 1e12) {
    return { ...details, ...amounts, reason: 'Computed ending cash exceeds the supported range.' };
  }
  return {
    ...details, ...amounts, status: 'reconciled', endingCash, source: modeled ? 'model_estimate' : 'computed',
    startingCapital, fixedExpenses: cashTotal([[monthlyFixed, month]]),
  };
}

/** Apply a cash identity to scoped forecasts while keeping the authored claims for review. */
export function reconcileCashFlow({ rows = [], entries, facts, requirements, horizon }, flag) {
  rows = rows.map((row) => ({ ...row, unit: canonicalUnit(row.unit) }));
  const cashEntries = entries.filter((entry) => entry.metric === 'cash_reserve' && entry.source !== 'target');
  const periods = new Map([...requirements.filter((item) => item.metric === 'cash_reserve' && item.scope === 'strategy'), ...cashEntries, ...rows]
    .filter((item) => item.unit).map((item) => [key(item), { unit: item.unit, month: item.month }]));
  const assessments = [...periods].map(([scope, period]) => {
    const scoped = rows.filter((row) => key(row) === scope);
    const check = checkPeriod(period, scoped, facts, horizon);
    const claims = cashEntries.filter((entry) => key(entry) === scope);
    if (check.status === 'reconciled') {
      const decreasing = Object.keys(cashMovements).some((field) => rows.some((row) =>
        row.unit === period.unit && row.month !== period.month && validAmount(row[field]) &&
        (row.month < period.month ? row[field] > check[field] : row[field] < check[field])));
      if (decreasing || claims.some((entry) => entry.evidence === 'conflicting' || !equal(entry.value, check.endingCash))) {
        check.status = 'conflicting';
        check.reason = decreasing ? 'Cumulative cash movements decrease between periods.' : 'The ending reserve claim disagrees with the cash identity.';
      }
    }
    if (check.status !== 'reconciled') {
      claims.forEach((entry) => { entry.evidence = 'unreconciled'; });
      if (claims.length || scoped.length) flag('cash_flow_unreconciled', `${period.unit} cash at month ${period.month ?? 'unknown'}: ${check.reason}`);
    } else {
      if (claims.length) {
        for (const entry of claims) Object.assign(entry, { value: check.endingCash, evidence: 'supported', source: check.source });
      } else {
        entries.push({
          ...period, metric: 'cash_reserve', value: check.endingCash, evidence: 'supported', source: check.source,
          basis: scoped[0]?.basis ?? 'Computed from the supplied cumulative cash movements and fixed-cost baseline.',
        });
      }
    }
    return check;
  });
  return assessments;
}
