import { asOfMonth, currencyValues, financialMeasurement, measureKey, metricLabel } from './decision-measures.js';
import { canonicalMetric, canonicalUnit } from './requirement-normalization.js';

const targetWords = /\b(?:minimum|maximum|target(?:ed)?|threshold|requirement|required|desired|goal|milestone|objective)\b/i;
const vagueBasis = /^(?:unknown|unverified|estimate|assumed|none|n\/?a|based on (?:the )?(?:plan|strategy|data|target|forecast|scenario))\W*$/i;
const unsupportedProse = /\b(?:at least|at most|below|above|between|up to|must|needs? to|aims? (?:for|to)|shortfall of)\b/i;

function targetOnly(text) {
  if (!targetWords.test(text)) return false;
  const reasoning = text.split(/\b(?:because|assuming|based on|derived from|calculated from|using)\b/i).at(1);
  return !reasoning || targetWords.test(reasoning) || (reasoning.match(/\p{L}+/gu) ?? []).length < 4;
}

export function projectionEvidence(projection, normalized = false) {
  if (normalized) projection = { ...projection, metric: canonicalMetric(projection.metric), unit: canonicalUnit(projection.unit) };
  const basis = projection.basis.trim();
  if (targetOnly(basis)) return { ...projection, source: 'target', evidence: 'unsupported' };
  // Require explanatory content. This is a screening rule, not verification of the assumption.
  const words = basis.match(/\p{L}[\p{L}\p{N}-]*/gu) ?? [];
  const grounded = words.length >= 5 && !vagueBasis.test(basis) &&
    /\d|\b(?:assum(?:es?|ing)|because|based on|derived from|calculated from|using)\b/i.test(basis) &&
    !/\b(?:based on (?:the )?(?:available|best available|provided) data|(?:based on|matches|reflects|equals) (?:the )?(?:target|requirement|threshold|plan|scenario))\W*$/i.test(basis);
  return { ...projection, source: 'model_estimate', evidence: grounded ? 'supported' : 'unsupported' };
}

export function narrativeMeasurements(texts, normalized = false) {
  return texts.filter(Boolean).flatMap((text) => text.split(
    /\n|;|(?<=[.!?])\s+|,?\s+(?=(?:and|with|resulting in|leading to|leaving|keeping)\s+(?:(?:an?|the|its)\s+)?(?:ending\s+)?(?:cash reserves?|ending cash|monthly revenue|revenue shortfalls?)\b)/i,
  )).flatMap((clause) => {
    if (unsupportedProse.test(clause) || targetOnly(clause)) return [];
    // An unscoped ending value stays unscoped. Prose in one metric cannot date another metric.
    const value = financialMeasurement(clause, undefined, normalized) ?? unlabelledCurrencyClaim(clause, normalized);
    return value ? [{ ...value, basis: clause.trim(), source: 'model_estimate', evidence: 'narrative_only' }] : [];
  });
}

function unlabelledCurrencyClaim(clause, normalized) {
  if (currencyValues(clause, normalized).length || /\bbetween\b|\d\s*(?:[-–]|to)\s*\d/i.test(clause) ||
      (normalized && /\b(?:lakhs?|crores?)\b/i.test(clause))) return null;
  const match = clause.match(/\b(cash reserves?|monthly revenue)\s*(?:(?:is|of|at|would be|projected at)\s+|[:=]\s*)?(-?\d[\d,]*(?:\.\d+)?)(?![\d,a-z])/i);
  if (!match) return null;
  const value = Number(match[2].replaceAll(',', ''));
  if (!Number.isFinite(value) || Math.abs(value) > 1e12) return null;
  const month = asOfMonth(clause, normalized);
  return { metric: /^cash/i.test(match[1]) ? 'cash_reserve' : 'monthly_revenue', value, unit: null, ...(month ? { month } : {}) };
}

/** Keep every recorded claim, withhold disputed values from constraint checks. */
export function reconcileProjections(projections = [], texts = [], normalized = false) {
  const entries = projections.map((projection) => projectionEvidence(projection, normalized));
  const findings = [];
  const flag = (code, metric, message) => findings.push({ code, metric, message });
  for (const entry of entries) {
    if (entry.evidence === 'unsupported') {
      flag(entry.source === 'target' ? 'target_as_projection' : 'unsupported_projection', entry.metric,
        `${metricLabel(entry.metric)} ${entry.source === 'target' ? 'restates a target or requirement' : 'has no sufficiently specific supporting assumption'}.`);
    }
  }
  for (const entry of entries) {
    if (entry.source !== 'target' && entries.some((other) => other.source !== 'target' && measureKey(other) === measureKey(entry) && other.value !== entry.value)) {
      entry.evidence = 'conflicting';
      flag('conflicting_values', entry.metric, `Conflicting ${metricLabel(entry.metric)} values for the same unit and month.`);
    }
  }
  for (const claim of narrativeMeasurements(texts, normalized)) {
    const candidates = entries.filter((entry) => entry.source !== 'target' && entry.metric === claim.metric);
    const exact = candidates.filter((entry) => measureKey(entry) === measureKey(claim));
    if (exact.length && exact.every((entry) => entry.value === claim.value)) continue;
    const mismatched = exact.length ? exact : candidates.filter((entry) => claim.unit === null || entry.value === claim.value ||
      entry.month === claim.month || (claim.month === undefined && entry.unit === claim.unit));
    for (const entry of mismatched) entry.evidence = 'conflicting';
    const code = exact.length ? 'narrative_projection_conflict' : 'narrative_measurement_unmatched';
    const scope = claim.month === undefined ? 'with no explicit month' : `at month ${claim.month}`;
    const quantity = `${claim.value}${claim.unit ? ` ${claim.unit}` : ' with no explicit currency'}`;
    const message = exact.length ? `The ${metricLabel(claim.metric)} claim of ${quantity} ${scope} disagrees with its structured measurement.`
      : `The ${metricLabel(claim.metric)} claim of ${quantity} ${scope} has no matching structured measurement.`;
    flag(code, claim.metric, message);
    entries.push({ ...claim, evidence: exact.length ? 'conflicting' : claim.evidence });
  }
  return { entries, findings };
}
