const units = new Map([['₹', 'INR'], ['€', 'EUR'], ['£', 'GBP'], ['US$', 'USD'], ['INR', 'INR'], ['USD', 'USD'], ['EUR', 'EUR'], ['GBP', 'GBP']]);
const currency = '(?:US\\$|INR|USD|EUR|GBP|₹|€|£)';
const numeric = '-?(?:\\d{1,2}(?:,\\d{2})+,\\d{3}|\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?';
const scale = 'lakhs?|crores?';
const amounts = new RegExp(
  `(?<![a-z0-9])(${currency})\\s*(${numeric})(?:\\s*(${scale})\\b)?(?![a-z\\d,]|\\.\\d|\\s*(?:${scale}|million|billion|thousand)\\b)|(?<![a-z\\d,.\u20b9])(${numeric})\\s*(?:(${scale})\\s*)?(${currency})(?![a-z\\d])`, 'gi',
);
const monthWords = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const ordinal = `(?:[1-9]\\d{0,2}|${monthWords.join('|')})`;
const period = new RegExp(`\\bmonth[\\s-]+(${ordinal})\\b(?![.][0-9])|\\b(?:after|by|within|at the end of)\\s+(${ordinal})[\\s-]+months?\\b`, 'gi');
const explicitPeriod = /\b(?:days?|weeks?|months?|quarters?|years?|daily|weekly|monthly|quarterly|annually|after|within|through|as of|any time)\b/i;
const atHorizon = /\b(?:ending|closing|at (?:the )?end of (?:the )?(?:decision|period|horizon))\b/i;
const metricAliases = new Map([
  ['cash_reserve', 'cash_reserve'], ['ending_cash', 'cash_reserve'], ['closing_cash', 'cash_reserve'],
  ['cash_balance', 'cash_reserve'], ['ending_cash_reserve', 'cash_reserve'],
  ['monthly_revenue', 'monthly_revenue'], ['revenue_per_month', 'monthly_revenue'],
]);
const cash = /\b(?:cash reserves?|cash in reserve|(?:closing|ending) cash(?: balance)?|cash balance)\b/i;
const revenue = /\b(?:monthly revenue|revenue per month)\b/i;
const comparisonText = (text) => text.replace(/\b(?:(?:greater than|above) or equal to|at or above)\b/gi, '>=')
  .replace(/\b(?:(?:less than|below) or equal to|at or below)\b/gi, '<=');

export const canonicalMetric = (metric) => metricAliases.get(metric) ?? metric;
export const canonicalUnit = (unit) => typeof unit === 'string' ? units.get(unit.toUpperCase()) ?? unit : unit;

export function normalizedCurrencyValues(text) {
  return [...text.matchAll(amounts)].flatMap(([, prefix, prefixed, firstScale, suffixed, secondScale, suffix]) => {
    const unit = canonicalUnit(prefix ?? suffix);
    const magnitude = (firstScale ?? secondScale ?? '').toLowerCase();
    // Lakh and crore carry no currency by themselves.
    if (magnitude && unit !== 'INR') return [];
    const exponent = magnitude.startsWith('crore') ? 7 : magnitude.startsWith('lakh') ? 5 : 0;
    const value = Number(`${(prefixed ?? suffixed).replaceAll(',', '')}e${exponent}`);
    return Number.isFinite(value) && Math.abs(value) <= 1e12 ? [{ unit, value }] : [];
  });
}

export function normalizedMonth(text) {
  const values = [...new Set([...text.matchAll(period)].map(([, at, until]) => {
    const value = at ?? until;
    return Number(value) || monthWords.indexOf(value.toLowerCase()) + 1;
  }))];
  return values.length === 1 && values[0] > 0 && values[0] <= 600 ? values[0] : undefined;
}

export function normalizedFinancialMeasurement(text, horizon) {
  text = comparisonText(text);
  const isCash = cash.test(text);
  const isRevenue = revenue.test(text);
  if (isCash === isRevenue || /\b(?:between|range|or|approximately|roughly|about)\b|\d\s*[-–]\s*\d/i.test(text)) return null;
  if (isCash && /\b(?:opening|beginning|start of)\b/i.test(text)) return null;
  const values = normalizedCurrencyValues(text);
  if (values.length !== 1) return null;
  const month = normalizedMonth(text) ?? (!explicitPeriod.test(text) && isCash && atHorizon.test(text) ? horizon : undefined);
  return { metric: isCash ? 'cash_reserve' : 'monthly_revenue', ...values[0], ...(month ? { month } : {}) };
}

const symbols = new Map([['>=', '>='], ['≥', '>='], ['<=', '<='], ['≤', '<='], ['>', '>'], ['<', '<'], ['=', '=']]);
const directions = [
  ['>=', ['no less than', 'not less than', 'at least', 'not below', 'must not fall below', 'minimum']],
  ['<=', ['no more than', 'not more than', 'at most', 'not above', 'must not exceed', 'maximum']],
  ['>', ['more than', 'greater than', 'above', 'exceeds']],
  ['<', ['less than', 'below', 'under']],
  ['=', ['equal to', 'exactly']],
];
const operators = new Map([...symbols, ...directions.flatMap(([op, terms]) => terms.map((term) => [term, op]))]);
const operatorPattern = new RegExp(`>=|<=|[≥≤<>=]|\\b(?:${directions.flatMap(([, terms]) => terms).sort((a, b) => b.length - a.length).join('|')})\\b`, 'gi');

export function requirementOperator(text) {
  text = comparisonText(text);
  if (/\b(?:if|unless|except|excluding|including|subject to|net of|only(?:\s+if)?|when|either|or|between|from)\b/i.test(text) ||
      /\band\b|,\s+\p{L}|(?:\bor\s+equal\b)|(?:!=|≠|=>|=<)/iu.test(text)) return null;
  const inverted = { '>=': '<=', '<=': '>=', '>': '<', '<': '>', '=': '=' };
  const matches = [...new Set([...text.matchAll(operatorPattern)].map(({ 0: token, index }) => {
    const operator = operators.get(token.toLowerCase());
    const left = text.slice(0, index);
    const right = text.slice(index + token.length);
    const currencyFirst = normalizedCurrencyValues(left).length && !normalizedCurrencyValues(right).length &&
      !cash.test(left) && !revenue.test(left) && (cash.test(right) || revenue.test(right));
    return currencyFirst ? inverted[operator] : operator;
  }))];
  return matches.length === 1 ? matches[0] : null;
}

// Split only before the recognizable start of an additional obligation. Ambiguous tails
// stay with their original clause so they cannot be silently discarded by the parser.
export function requirementClauses(text) {
  if (/\b(?:or|unless|if)\b/i.test(comparisonText(text))) return [text];
  return text.split(/(?:,?\s+and\s+|,\s+)(?=(?:achieve|at least|at most|avoid|cap|cash reserve|closing cash|do not|ending cash|ensure|generate|keep|maintain|max(?:imum)?|meet|min(?:imum)?|monthly revenue|must|no|reach|retain|and)\b)/i)
    .map((part) => part.replace(/^and\s+/i, '').trim()).filter(Boolean);
}
