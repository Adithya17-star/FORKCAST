import { asOfMonth, currencyValues } from './decision-measures.js';

export function decimalDistance(left, right) {
  const decimal = (value) => {
    const [coefficient, exponent] = value.toExponential().split('e');
    const digits = coefficient.split('.')[1]?.length ?? 0;
    return { integer: BigInt(coefficient.replace('.', '')), power: Number(exponent) - digits };
  };
  const a = decimal(Math.max(left, right));
  const b = decimal(Math.min(left, right));
  const power = Math.min(a.power, b.power);
  const scale = ({ integer, power: exponent }) => integer * 10n ** BigInt(exponent - power);
  return Number(`${scale(a) - scale(b)}e${power}`);
}

export function targetDifference(requirement, check) {
  if (check?.value == null || !['satisfied', 'violated'].includes(check.status)) return null;
  if (check.value === requirement.value) return { kind: check.status === 'violated' ? 'strict_boundary' : 'at_target', value: 0 };
  const above = check.value > requirement.value;
  const kind = requirement.operator.startsWith('<') ? (above ? 'excess' : 'headroom')
    : !above ? 'shortfall' : requirement.operator === '=' ? 'excess' : 'surplus';
  return { kind, value: decimalDistance(check.value, requirement.value) };
}

export function judgeRequirementTargets(assessment, strategyId) {
  const strategy = assessment.strategies.find((item) => item.strategyId === strategyId);
  if (!strategy) return [];
  const realistic = strategy.scenarios.find((item) => item.type === 'realistic');
  return assessment.requirements.map((requirement) => {
    const { id, label, metric, kind, operator, unit, month, value, scope } = requirement;
    // An unknown realistic result must stay unknown even if Revision made a comparable estimate.
    const basis = scope === 'baseline' ? 'baseline' : realistic ? 'realistic' : 'revision';
    const checks = scope === 'baseline' ? assessment.baselineChecks : (realistic?.checks ?? strategy.checks);
    const check = checks.find((item) => item.requirementId === id);
    return {
      requirementId: id, label, metric, kind, operator, unit, ...(month == null ? {} : { month }),
      target: value, basis, status: check?.status ?? 'unknown',
      ...(check?.value == null ? {} : { assessedValue: check.value, difference: targetDifference(requirement, check) }),
    };
  });
}

const metricAliases = {
  cash_reserve: ['reserve', 'ending cash', 'cash balance'],
  monthly_revenue: ['monthly revenue', 'revenue target'],
};
const normalize = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const mentions = (text, phrase) => ` ${text} `.includes(` ${phrase} `) || ` ${text} `.includes(` ${phrase}s `);

function referencedRequirements(text, requirements) {
  const normalized = normalize(text);
  return requirements.filter(({ metric, label }) =>
    [metric.replaceAll('_', ' '), normalize(label), ...(Object.hasOwn(metricAliases, metric) ? metricAliases[metric] : [])]
      .some((phrase) => phrase && mentions(normalized, phrase)));
}

const requirementWords = /\b(?:hard constraints?|requirements?|required|targets?|thresholds?|minimum|maximum|caps?|limits?|floor|ceiling)\b/i;
const positiveCompliance = /\b(?:meets?|meeting|satisf(?:y|ies|ying)|achiev(?:e|es|ing)|clear(?:s|ing)?|exceed(?:s|ing)?|fulfill(?:s|ing)?|compl(?:y|ies|ying) with|respects?|maintains?|maintaining|remains? above|stays? above|passes?|met|satisfied|compliant|within)\b/i;
const qualified = /\b(?:if|whether|only when|provided that|does not|do not|cannot|fails? to|to (?:meet|satisfy|achieve|maintain)|not (?:yet |fully )?(?:compliant|met|satisfied)|no fully compliant|neither|must|needs? to|verify|test|check|validate)\b/i;
const currencyAmount = /[₹$€£]\s*\d|\d\s*(?:lakhs?|crores?)\b/i;
const measurementPeriod = /\bmonth\s+\d+\b|\b\d+\s+months?\b/gi;
const workDuration = /\b\d+(?:\.\d+)?\s*(?:hours?|days?|weeks?)\b(?:\s*(?:\/|per\s+)\s*(?:day|week|month)\b)?/gi;
const requirementValue = /\b(?:target|threshold|required|minimum|maximum|floor|ceiling|cap|limit)\b.{0,32}\b(?:is|of|was|at|to|under|over|below|above)\s*(?:[A-Z]{3}\s*)?[₹$€£]?\s*\d|\d[\d,.]*\s*(?:[A-Z]{3}|lakhs?|crores?)?\s+(?:as|for)\s+(?:the\s+)?(?:target|threshold|requirement|cap|limit)\b/i;

// Factual compliance is rendered from typed checks. Free text may explain the preference
// or discuss what to verify, but these recognizable assertions must use the structured checks.
export function judgeRequirementNarrativeIssues(output, requirements) {
  const fields = [
    output.executiveSummary, output.recommendation, output.confidence?.rationale, ...(output.reasons ?? []),
    output.analystScoreReview?.overrideReason,
    ...(output.alternatives ?? []).map((item) => item.whyNot),
    ...(output.riskAnalysis ?? []).flatMap((item) => [item.risk, item.mitigation]),
    ...(output.assumptions ?? []), ...(output.uncertainties ?? []),
    ...(output.agentDisagreements ?? []).map((item) => item.resolution),
    ...(output.actionPlan ?? []).flatMap((item) => [item.timeframe, item.action]),
  ];
  const clauses = fields.filter(Boolean).flatMap((text) => text.split(/\n|;|(?<=[.!?])\s+|,\s*(?=[a-z])|\b(?:but|whereas|while)\b/i));
  return clauses.some((text) =>
    (requirements.length > 0 && requirementValue.test(text.replace(measurementPeriod, ''))) ||
    (positiveCompliance.test(text) && !qualified.test(text) && (
      /\b(?:fully compliant|all hard constraints|all (?:the )?requirements)\b/i.test(text) ||
      referencedRequirements(text, requirements).length > 0 ||
      (requirements.length > 0 && requirementWords.test(text))
    )),
  ) ? ['Judge prose must leave compliance assertions and numerical targets to the recorded requirement checks. Describe the preference, gap or verification needed.'] : [];
}

export const requirementVerificationAction = 'Verify the linked requirement against documented evidence.';

export function judgeActionIssues(actions, targets) {
  const issues = [];
  const byId = new Map(targets.map((row) => [row.requirementId, row]));
  for (const [index, item] of actions.entries()) {
    const path = `actionPlan[${index}]`;
    const linked = byId.get(item.requirementId);
    const referenced = referencedRequirements(item.action, targets);
    if (item.requirementId !== undefined && !linked) issues.push(`${path}.requirementId must reference an applicable requirement.`);
    if (item.source === 'requirement_check' && (!linked || item.action !== requirementVerificationAction || item.timeframe !== 'Before committing')) {
      issues.push(`${path} must use the application's requirement verification instruction.`);
    }
    if (referenced.length && !referenced.some((row) => row.requirementId === item.requirementId)) {
      issues.push(`${path}.requirementId must link to the structured metric discussed in the action.`);
    }
    const period = asOfMonth(item.action);
    if (linked && referenced.length && period !== undefined && linked.month !== undefined && period !== linked.month) {
      issues.push(`${path}.action must use the linked requirement's measurement period. Use timeframe for the work schedule.`);
    }
    const text = `${item.timeframe} ${item.action}`.replace(measurementPeriod, '');
    const discussesTarget = Boolean(requirementWords.test(text) || referenced.length || linked);
    const hasBareNumber = /\d/.test(item.action.replace(measurementPeriod, '').replace(workDuration, ''));
    const hasQuantity = currencyValues(text).length || currencyAmount.test(text) ||
      targets.some(({ unit }) => {
        const escaped = unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(?:\\d\\s*${escaped}(?![\\w])|\\b${escaped}\\s*\\d)`, 'i').test(text);
      });
    if (targets.length && discussesTarget && (hasQuantity || hasBareNumber)) {
      issues.push(`${path}.action must leave numerical targets, forecasts and thresholds to the structured checks or recorded scenario warnings.`);
    }
  }
  return issues;
}

// The caller checks the complete component schema first. Never detach a claim
// from its strategy ID or turn a disputed quantity into a qualitative success.
export function isolateJudgeNarrative(component, value, issues, requirements) {
  const result = structuredClone(value);
  let changed = false;
  function clean(text, label, project = (sentence) => ({ reasons: [sentence] })) {
    const unsafe = (sentence) => {
      const prose = sentence.replace(measurementPeriod, '');
      return issues(project(sentence)).length > 0 || currencyValues(sentence, true).length > 0 ||
        currencyAmount.test(sentence) ||
        (referencedRequirements(sentence, requirements).length > 0 && /\d/.test(prose));
    };
    if (!unsafe(text)) return text;
    changed = true;
    // Keep independent sentences only. Never split a condition from its consequence at a comma.
    const kept = text.split(/(?<=[.!?])\s+/).filter((part) =>
      !unsafe(part) && !/^(?:this|that|it|therefore|thus|these|those|consequently)\b/i.test(part.trim()));
    const retained = kept.join(' ').trim();
    return retained && !unsafe(retained) ? retained : label + ' unavailable after validation.';
  }

  switch (component) {
    case 'risks':
      for (const row of result.riskAnalysis) {
        row.risk = clean(row.risk, 'Risk description', (risk) => ({ riskAnalysis: [{ risk }] }));
        if (row.risk === 'Risk description unavailable after validation.') row.severity = 'unspecified';
        row.mitigation = clean(row.mitigation, 'Mitigation', (mitigation) => ({ riskAnalysis: [{ mitigation }] }));
      }
      break;
    case 'alternatives':
      for (const row of result.alternatives) {
        row.whyNot = clean(row.whyNot, 'Alternative explanation', (whyNot) => ({ alternatives: [{ ...row, whyNot }] }));
      }
      break;
    case 'disagreements':
      for (const row of result.agentDisagreements) row.resolution = clean(row.resolution, 'Disagreement explanation');
      break;
    case 'assumptions':
      result.assumptions = result.assumptions.map((text) => clean(text, 'Assumption'));
      result.uncertainties = result.uncertainties.map((text) => clean(text, 'Uncertainty'));
      break;
    case 'summary':
      result.executiveSummary = clean(result.executiveSummary, 'Executive summary');
      result.recommendation = clean(result.recommendation, 'Recommendation rationale', (recommendation) => ({ recommendation }));
      break;
    case 'confidence-reasons':
      result.reasons = result.reasons.map((text) => clean(text, 'Supporting reason'));
      result.confidence.rationale = clean(result.confidence.rationale, 'Rating rationale');
      break;
  }
  return changed ? result : value;
}
