const number = String.raw`(?:\d{1,2}(?:,\d{2})+,\d{3}|\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const currency = '(?:INR|USD|EUR|GBP|₹|€|£)';
const operand = `(?:${currency}\\s*)?${number}`;
const equation = new RegExp(`(?<![\\w,.])((?:${currency}|[\\d.,()+*/ \\t-]){1,180})=\\s*(-?\\s*${operand})(?!\\w|[,.]\\d)`, 'gi');
const tokens = new RegExp(`${operand}|[()+*/-]`, 'gi');
const currencies = new RegExp(currency, 'gi');
const operators = { '+': 'add', '-': 'subtract', '*': 'multiply', '/': 'divide' };
const unitNames = { '₹': 'INR', '€': 'EUR', '£': 'GBP' };
const numeric = (text) => Number(text.replace(currencies, '').replace(/[,\s]/g, ''));
const bounded = (value) => Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;

export function calculate(operation, left, right) {
  if (!bounded(left) || !bounded(right)) return null;
  let value;
  switch (operation) {
    case 'add': value = left + right; break;
    case 'subtract': value = left - right; break;
    case 'multiply': value = left * right; break;
    case 'divide': value = left / right; break;
    default: return null;
  }
  return bounded(value) ? value : null;
}

function evaluateTokens(input) {
  const parts = input.match(tokens) ?? [];
  if (parts.length < 3 || parts.length > 24 || parts.join('').replace(/\s/g, '') !== input.replace(/\s/g, '')) return null;
  let index = 0;
  function factor() {
    const token = parts[index++];
    if (token !== '(') return token && /\d/.test(token) ? numeric(token) : null;
    const value = expression();
    return parts[index++] === ')' ? value : null;
  }
  function collect(read, allowed) {
    let value = read();
    while (allowed.includes(parts[index])) value = calculate(operators[parts[index++]], value, read());
    return value;
  }
  const term = () => collect(factor, ['*', '/']);
  const expression = () => collect(term, ['+', '-']);
  const value = expression();
  return index === parts.length && bounded(value) ? value : null;
}

function result(expected, claimed, unit, form) {
  const comparable = expected !== null && bounded(claimed);
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(expected), Math.abs(claimed)) * 4;
  const status = !comparable ? 'unverified' : Math.abs(expected - claimed) <= tolerance ? 'correct' : 'incorrect';
  return { form, unit, status, claimed: bounded(claimed) ? claimed : null, computed: expected };
}

export function checkArithmetic(claims = [], texts = []) {
  const structured = claims.map(({ operation, operands: [left, right], result: claimed, unit }) =>
    result(calculate(operation, left, right), claimed, unit ?? null, 'structured'));
  const narrative = texts.flatMap((text) => [...text.matchAll(equation)].map(([match, expression, rhs]) => {
    const units = [...new Set((match.match(currencies) ?? []).map((item) => unitNames[item] ?? item.toUpperCase()))];
    return result(units.length <= 1 ? evaluateTokens(expression.trim().replace(/^,\s*/, '')) : null, numeric(rhs), units.length === 1 ? units[0] : null, 'narrative');
  }));
  return [...structured, ...narrative];
}
