import { serviceBaseUrl } from './service-url.js';
import { isDeepStrictEqual } from 'node:util';
import { decisionMeasuresSchema, outputSchemas, withheldConfidenceSchema } from './agents/schemas.js';
import { eligibleRecommendationIds, evaluateDecision, judgeComplianceIssues, partialJudgeSummary, insufficientJudge } from './decision-integrity.js';
import { judgeActionIssues, judgeRequirementNarrativeIssues, judgeRequirementTargets } from './judge-requirements.js';
import { completeDisagreement, scenarioOverview, scenarioComparisonInputs, scenarioConsistencyIssues } from './scenario-consistency.js';
import { measureKey } from './decision-measures.js';

const text = (value, max = 4000) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const list = (value, maxItems = 12, maxLength = 1000) => Array.isArray(value) && value.length <= maxItems && value.every((item) => text(item, maxLength));
const numberIn = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const idList = (items) => (Array.isArray(items) ? items.map((item) => typeof item === 'string' ? item : item?.id).filter(Boolean) : []);
const duplicates = (items) => [...new Set(items.filter((value, index) => items.indexOf(value) !== index))];
const sameIds = (left, right) => left.length === right.length && left.every((value) => right.includes(value));

export function validateDecisionInput(input) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['Request body must be a JSON object.'] };
  if (!text(input.title, 120)) errors.push('Title is required and must be 120 characters or fewer.');
  if (!text(input.question, 5000)) errors.push('Decision question is required and must be 5,000 characters or fewer.');
  if (input.context !== undefined && (typeof input.context !== 'string' || input.context.length > 8000)) errors.push('Context must be 8,000 characters or fewer.');
  if (input.objectives !== undefined && (typeof input.objectives !== 'string' || input.objectives.length > 4000)) errors.push('Objectives must be 4,000 characters or fewer.');
  for (const field of ['constraints', 'alternatives']) {
    const maxItems = field === 'alternatives' ? 6 : 12;
    if (input[field] !== undefined && (!Array.isArray(input[field]) || input[field].length > maxItems || !input[field].every((item) => text(item, 500)))) {
      errors.push(`${field} must be a list of up to ${maxItems} items, each 500 characters or fewer.`);
    }
  }
  if (input.measures !== undefined) {
    const measureIssues = schemaIssues(decisionMeasuresSchema, input.measures, 'measures');
    errors.push(...measureIssues);
    if (!measureIssues.length) {
      if (duplicates((input.measures.facts ?? []).map(measureKey)).length) errors.push('measures.facts must contain each metric, unit and month only once.');
      if (duplicates((input.measures.requirements ?? []).map((item) => item.id)).length) errors.push('measures.requirements must use unique IDs.');
    }
  }
  return { ok: errors.length === 0, errors };
}

export function validateSettings(input) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['Request body must be a JSON object.'] };
  if (input.ollamaBaseUrl !== undefined && !serviceBaseUrl(input.ollamaBaseUrl)) {
    errors.push('Ollama URL must be a valid HTTP(S) base URL without credentials, query, or fragment.');
  }
  if (input.model !== undefined && !text(input.model, 120)) errors.push('Model name is required and must be 120 characters or fewer.');
  if (input.style !== undefined && !['concise', 'balanced', 'thorough'].includes(input.style)) errors.push('Style must be concise, balanced, or thorough.');
  if (input.timeoutMs !== undefined && (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 10_000 || input.timeoutMs > 600_000)) {
    errors.push('Ollama timeout must be a whole number between 10,000 and 600,000 milliseconds.');
  }
  return { ok: errors.length === 0, errors };
}

export const isText = text;
export const isList = list;
export const isNumberIn = numberIn;

function schemaIssues(schema, value, field = 'output') {
  if (schema.anyOf) {
    const [complete, unavailable] = schema.anyOf;
    return schemaIssues(value?.evidenceStatus === 'unavailable' ? unavailable : complete, value, field);
  }
  const issues = [];
  const fail = (message) => issues.push(`${field} ${message}`);
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${field} must be an object`];
    if (schema.properties.evidenceGaps) {
      const gaps = Array.isArray(value.evidenceGaps) ? value.evidenceGaps : [];
      if (gaps.some((key) => ['outcome', 'repeated-outcome'].includes(key)) === Object.hasOwn(value, 'outcome')) {
        fail('must contain either a consequence or an explicit outcome gap');
      }
      if (gaps.includes('cash') && (value.cashFlows || Array.isArray(value.projections) && value.projections.some((item) => item?.metric === 'cash_reserve'))) {
        fail('cannot contain cash evidence while cash is disputed');
      }
    }
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) issues.push(`${field}.${key} is required`);
    for (const [key, item] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, key)) {
        if (schema.additionalProperties === false) issues.push(`${field}.${key} is not an allowed field`);
        continue;
      }
      issues.push(...schemaIssues(schema.properties[key], item, `${field}.${key}`));
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) return [`${field} must be an array`];
    if (schema.minItems !== undefined && value.length < schema.minItems) fail(`must contain at least ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail(`must contain at most ${schema.maxItems} items`);
    value.slice(0, schema.maxItems ?? value.length).forEach((item, index) => issues.push(...schemaIssues(schema.items, item, `${field}[${index}]`)));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string') return [`${field} must be a string`];
    if (schema.minLength !== undefined && value.trim().length < schema.minLength) fail('must not be empty');
    if (schema.maxLength !== undefined && value.length > schema.maxLength) fail(`must be ${schema.maxLength} characters or fewer`);
    if (schema.pattern && !(new RegExp(schema.pattern)).test(value)) fail('contains unsupported characters');
    if (schema.enum && !schema.enum.includes(value)) fail(`must be one of: ${schema.enum.join(', ')}`);
  } else if (schema.type === 'number' || schema.type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return [`${field} must be a number`];
    if (schema.type === 'integer' && !Number.isInteger(value)) fail('must be an integer');
    if (schema.minimum !== undefined && value < schema.minimum) fail(`must be at least ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) fail(`must be at most ${schema.maximum}`);
  }
  return issues;
}

function placeholderIssues(value, field = 'output', issues = []) {
  // Typed requirement identifiers and labels come from the user's structured inputs.
  if (field === 'output.requirementTargets' || /^output\.actionPlan\[\d+\]\.requirementId$/.test(field)) return issues;
  if (typeof value === 'string') {
    const normalized = value.replace(/\p{Cf}/gu, '').trim();

    const genericPlaceholder =
      /^(?:\.{3,}|…+|todo|tbd|placeholder|sample text)$/i.test(normalized);

    const schemaExample =
      /^(?:string|number|boolean|object|array|integer|null)$/i.test(normalized) &&
      /(?:^|\.)(?:executiveSummary|recommendation)$/.test(field);

    // Catch model-generated filler such as "sentence for Option_B".
    const templatePlaceholder =
      /^(?:sentence|assumption|consequence|early.?warning|outcome|rationale|description|reason)\s+for\s+(?:option|strategy)[_\s-]?[a-z0-9]+\b/i.test(normalized);
    const emptyUnknown = /\.keyUnknowns\[\d+\]$/.test(field) && !/[\p{L}\p{N}]/u.test(normalized);

    if (emptyUnknown || (!normalized && value.length > 0 && /\p{Cf}/u.test(value)) || genericPlaceholder || schemaExample || templatePlaceholder) {
      issues.push(`${field} is unresolved placeholder text; provide decision-specific content.`);
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => placeholderIssues(item, `${field}[${index}]`, issues));
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      placeholderIssues(item, `${field}.${key}`, issues);
    }
  }

  return issues;
}

/** Validate an internal structured-output component against its exact schema. */
export function schemaOutputIssues(schema, value, { allowPlaceholders = false } = {}) {
  if (!schema) return ['Unknown output schema.'];
  const issues = schemaIssues(schema, value);
  if (!allowPlaceholders) issues.push(...placeholderIssues(value));
  return issues.slice(0, 30);
}

export function agentOutputIssues(stage, value, {
  allowPlaceholders = false,
  allowLegacyConfidencePercent = false,
  allowKnownPersistedTitleCutoff = false,
} = {}) {
  let schema = outputSchemas[stage];
  if (!schema) return [`Unknown agent stage: ${stage}`];
  if (allowLegacyConfidencePercent && ['judge', 'report'].includes(stage)) {
    schema = structuredClone(schema);
    schema.properties.confidence.properties.score.maximum = 100;
  }
  if (['judge', 'report'].includes(stage) && value?.confidence?.level === 'unavailable') {
    schema = { ...schema, properties: { ...schema.properties, confidence: withheldConfidenceSchema } };
  }
  if (['judge', 'report'].includes(stage) && value?.recommendedStrategyId === undefined && value?.confidence?.level === 'unavailable') {
    schema = { ...schema, required: schema.required.filter((key) => key !== 'recommendedStrategyId') };
    if (value.analystScoreReview || Object.entries(insufficientJudge).some(([key, item]) => !isDeepStrictEqual(value[key], item))) {
      return ['An abstention must use the verified insufficient-evidence decision.'];
    }
  }
  const issues = schemaOutputIssues(schema, value, { allowPlaceholders });
  if (issues.length) return issues.slice(0, 30);
  if (['strategist', 'revision'].includes(stage)) {
    const ids = idList(value.strategies);
    if (duplicates(ids).length) issues.push('output.strategies must use unique IDs');
    if (!ids.includes(value.recommendedStrategyId)) issues.push('output.recommendedStrategyId must refer to an available strategy');
    if (stage === 'strategist') {
      value.strategies.forEach((strategy, index) => {
        // Target the known mid-word cutoff without guessing at arbitrary final words.
        if (!allowKnownPersistedTitleCutoff && /\bwhilecontin[.,!?;:]?$/i.test(strategy.title.trim())) {
          issues.push(`output.strategies[${index}].title must end in a complete word; use its existing description as context.`);
        }
      });
    }
  }
  if (stage === 'simulator') {
    const types = value.scenarios.map((scenario) => scenario.type);
    if (new Set(types).size !== 3 || !['optimistic', 'realistic', 'pessimistic'].every((type) => types.includes(type))) {
      issues.push('output.scenarios must contain one optimistic, realistic, and pessimistic result');
    }
  }
  return issues.slice(0, 30);
}

export function validateAgentOutput(stage, value, options) {
  return agentOutputIssues(stage, value, options).length === 0;
}

const scheduleNumberWords = new Map([
  ['a', 1], ['an', 1], ['once', 1], ['one', 1], ['twice', 2], ['two', 2], ['three', 3], ['four', 4],
  ['five', 5], ['six', 6], ['seven', 7], ['eight', 8], ['nine', 9], ['ten', 10], ['eleven', 11], ['twelve', 12],
]);
const scheduleQuantityPattern = /\b(\d+(?:\.\d+)?|a|an|once|one|twice|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*-?\s*(hours?|hrs?|h|days?|videos?|posts?|sessions?|times?)\b/gi;
const scheduleCadencePattern = /\b(daily|weekly|monthly|per\s+(?:day|week|month)|each\s+(?:day|week|month)|every\s+(?:day|week|month)|a\s+(?:day|week|month))\b|\/\s*(?:day|week|month)\b/gi;
const scheduleActivityPatterns = [
  { activity: 'employment', pattern: /\b(?:jobs?|employment|applications?|interviews?|career)\b/gi },
  { activity: 'content', pattern: /\b(?:youtube|videos?|production|channel|content|editing)\b/gi },
  { activity: 'learning', pattern: /\b(?:study|studying|learning|courses?|practice)\b/gi },
];

function cadenceName(cue) {
  const normalized = cue.toLowerCase();
  if (normalized.includes('day')) return 'day';
  if (normalized.includes('week')) return 'week';
  if (normalized.includes('month')) return 'month';
  return null;
}

function nearestSentence(text, start, end) {
  const boundaries = /[.!?;\n]/g;
  let sentenceStart = 0;
  let sentenceEnd = text.length;
  for (const match of text.matchAll(boundaries)) {
    if (match.index < start) sentenceStart = match.index + 1;
    else { sentenceEnd = match.index; break; }
  }
  return { start: sentenceStart, end: sentenceEnd, value: text.slice(sentenceStart, sentenceEnd) };
}

function scheduleCadence(text, start, end, sentence, allowSentenceFallback = true) {
  const before = text.slice(Math.max(sentence.start, start - 24), start);
  const after = text.slice(end, Math.min(sentence.end, end + 32));
  const directCues = [
    ...[...before.matchAll(/(?:\/|\bper\s+|\beach\s+|\bevery\s+|\ba\s+)(day|week|month)\s*$|\b(daily|weekly|monthly)\s*$/gi)].map((m) => m[1] ?? m[2]),
    ...[...after.matchAll(/^\s*(?:\/|per\s+|each\s+|every\s+|a\s+)(day|week|month)\b|^\s*(daily|weekly|monthly)\b/gi)].map((m) => m[1] ?? m[2]),
  ].map(cadenceName).filter(Boolean);
  const uniqueDirect = [...new Set(directCues)];
  if (uniqueDirect.length === 1) return uniqueDirect[0];
  if (uniqueDirect.length > 1) return null;
  if (!allowSentenceFallback) return null;
  const sentenceCues = [...new Set([...sentence.value.matchAll(scheduleCadencePattern)].map((m) => cadenceName(m[0])).filter(Boolean))];
  return sentenceCues.length === 1 ? sentenceCues[0] : null;
}

function scheduleActivity(text, start, end, sentence) {
  const nextQuantityPattern = new RegExp(scheduleQuantityPattern.source, 'gi');
  nextQuantityPattern.lastIndex = end;
  const nextQuantity = nextQuantityPattern.exec(text);
  const forwardEnd = Math.min(sentence.end, end + 48, nextQuantity?.index ?? sentence.end);
  const forwardWindow = text.slice(end, Math.max(end, forwardEnd));
  const forward = [];
  for (const { activity, pattern } of scheduleActivityPatterns) {
    pattern.lastIndex = 0;
    for (const match of forwardWindow.matchAll(pattern)) forward.push({ activity, distance: match.index });
  }
  forward.sort((a, b) => a.distance - b.distance);
  if (forward.length) {
    const closest = forward.filter((item) => item.distance === forward[0].distance);
    const activities = [...new Set(closest.map((item) => item.activity))];
    return activities.length === 1 ? activities[0] : null;
  }

  const windowStart = Math.max(sentence.start, start - 48);
  const windowEnd = Math.min(sentence.end, end + 48);
  const window = text.slice(windowStart, windowEnd);
  const candidates = [];
  for (const { activity, pattern } of scheduleActivityPatterns) {
    pattern.lastIndex = 0;
    for (const match of window.matchAll(pattern)) {
      const matchStart = windowStart + match.index;
      const matchEnd = matchStart + match[0].length;
      const distance = matchEnd < start ? start - matchEnd : matchStart > end ? matchStart - end : 0;
      candidates.push({ activity, distance });
    }
  }
  candidates.sort((a, b) => a.distance - b.distance);
  if (!candidates.length) return null;
  const closest = candidates.filter((item) => item.distance === candidates[0].distance);
  const activities = [...new Set(closest.map((item) => item.activity))];
  return activities.length === 1 ? activities[0] : null;
}

function extractScheduleFacts(value, path) {
  if (typeof value !== 'string') return [];
  const facts = [];
  for (const match of value.matchAll(scheduleQuantityPattern)) {
    const rawAmount = match[1].toLowerCase();
    const amount = Number.isFinite(Number(rawAmount)) ? Number(rawAmount) : scheduleNumberWords.get(rawAmount);
    const rawUnit = match[2].toLowerCase();
    const unit = /^(?:h|hr|hrs|hour|hours)$/.test(rawUnit) ? 'hours'
      : /^day/.test(rawUnit) ? 'days'
        : /^video/.test(rawUnit) ? 'videos'
          : /^post/.test(rawUnit) ? 'posts'
            : /^session/.test(rawUnit) ? 'sessions' : 'times';
    const end = match.index + match[0].length;
    const sentence = nearestSentence(value, match.index, end);
    const cadence = scheduleCadence(value, match.index, end, sentence, unit !== 'days');
    // Bare durations such as “the next 30 days” are dates, not allocations.
    if (unit === 'days' && !cadence) continue;
    if (['videos', 'posts', 'sessions', 'times'].includes(unit) && !cadence) continue;
    facts.push({
      amount, unit, cadence: cadence ?? 'unspecified',
      activity: scheduleActivity(value, match.index, end, sentence), path,
      text: match[0].trim(),
    });
  }
  return facts;
}

function sameScheduleFact(left, right) {
  return left.amount === right.amount && left.unit === right.unit && left.cadence === right.cadence && left.activity === right.activity;
}

/** Validate Judge time allocations against the selected revised strategy only. */
export function judgeScheduleIssues(output, selectedStrategy) {
  if (!selectedStrategy || typeof selectedStrategy !== 'object') return ['Judge schedule validation requires the selected revised strategy.'];
  const sourceText = [selectedStrategy.title, selectedStrategy.description, selectedStrategy.rationale, ...(selectedStrategy.tradeoffs ?? [])];
  const authoritative = sourceText.flatMap((value, index) => extractScheduleFacts(value, `selectedStrategy[${index}]`));
  const riskAnalysis = Array.isArray(output?.riskAnalysis) ? output.riskAnalysis : [];
  const actionPlan = Array.isArray(output?.actionPlan) ? output.actionPlan : [];
  const mentions = [
    ...riskAnalysis.flatMap((item, index) => [
      ...extractScheduleFacts(item.risk, `riskAnalysis[${index}].risk`),
      ...extractScheduleFacts(item.mitigation, `riskAnalysis[${index}].mitigation`),
    ]),
    ...actionPlan.flatMap((item, index) => [
      ...extractScheduleFacts(item.timeframe, `actionPlan[${index}].timeframe`),
      ...extractScheduleFacts(item.action, `actionPlan[${index}].action`),
    ]),
  ];
  const issues = [];
  for (const fact of mentions) {
    if (!authoritative.some((source) => sameScheduleFact(fact, source))) {
      issues.push(`output.${fact.path} includes an unverified numeric schedule (${fact.text}); use only the selected strategy's stated schedule or omit numeric allocations.`);
    }
  }
  const riskFacts = mentions.filter((fact) => fact.path.startsWith('riskAnalysis'));
  const actionFacts = mentions.filter((fact) => fact.path.startsWith('actionPlan'));
  for (const risk of riskFacts) {
    for (const action of actionFacts) {
      if (risk.activity !== null && risk.activity === action.activity &&
          risk.unit === action.unit && (risk.amount !== action.amount || risk.cadence !== action.cadence)) {
        issues.push(`output.${action.path} conflicts with output.${risk.path} on a numeric schedule; preserve the selected strategy's same activity, amount, and cadence in both components.`);
      }
    }
  }
  return [...new Set(issues)];
}

export function rankAnalystEvaluations(evaluations = []) {
  let lastScore;
  let lastRank = 0;
  return [...evaluations].sort((a, b) => b.score - a.score || a.strategyId.localeCompare(b.strategyId)).map((item, index) => {
    if (item.score !== lastScore) lastRank = index + 1;
    lastScore = item.score;
    return { strategyId: item.strategyId, score: item.score, rank: lastRank };
  });
}

export function judgeAlternativeScoreIssues(alternatives, selectedId, analyst) {
  const scores = new Map(analyst.evaluations.map(({ strategyId, score }) => [strategyId, score]));
  const selectedScore = scores.get(selectedId);
  const comparison = /(?:^|[.!?;]\s+)(?:the\s+)?(?:analyst(?:[’']s)?\s+)?score(?:\s*(?:of\s+|:\s*)?\(?\s*(\d{1,3})(?:\s*\/\s*100)?\s*\)?)?\s*(?:(?:is|was)\s+)?(?:(?:significantly|slightly|substantially)\s+)?(higher than|lower than|above|below|equal to|the same as)\s+(?:that of\s+)?(?:the\s+)?(?:recommended|selected|chosen)\s+(?:strategy|option|path)\b(?:[’']s\s+(\d{1,3})\s*\/\s*100)?/gi;
  return alternatives.flatMap(({ strategyId, whyNot }, index) => {
    const score = scores.get(strategyId);
    if (score === undefined || selectedScore === undefined) return [];
    const expected = score > selectedScore ? 'higher' : score < selectedScore ? 'lower' : 'equal';
    const wrong = [...whyNot.trim().matchAll(comparison)].some(([, reported, direction, reportedSelected]) => {
      const claimed = /higher|above/i.test(direction) ? 'higher' : /lower|below/i.test(direction) ? 'lower' : 'equal';
      return claimed !== expected || (reported !== undefined && Number(reported) !== score) ||
        (reportedSelected !== undefined && Number(reportedSelected) !== selectedScore);
    });
    return wrong ? [`output.alternatives[${index}].whyNot misstates the Analyst score comparison for ${strategyId}. Its score is ${score}/100, ${expected} ${expected === 'equal' ? 'to' : 'than'} the selected option's ${selectedScore}/100. Correct or omit the comparison.`] : [];
  });
}

export const scenarioOutcomeIssue = 'output.outcome must describe what changes in this scenario in a concrete sentence.';

const scenarioHeading = /^(?:the )?(?:(?:optimistic|realistic|pessimistic) )?(?:scenario|outcome) for\b/;
const genericScenarioSubject = /^(?:the )?(?:(?:optimistic|realistic|pessimistic) )?(?:scenario|outcome)\b/;
const changeVerbs = new Set(`accelerate accelerates cancel cancels churn churns close closes collapse collapses decline declines decrease decreases
  delay delays deplete depletes double doubles drain drains drop drops erode erodes exceed exceeds expire expires fail fails fall falls fell
  freeze freezes grow grows grew halt halts halve halves hold holds improve improves increase increases jump jumps lag lags leave leaves left
  lose loses miss misses outpace outpaces recover recovers reduce reduces rise rises rose shorten shortens shrink shrinks shrank sink sinks sank
  slip slips slow slows soar soars stall stalls stop stops strain strains surge surges taper tapers tighten tightens weaken weakens worsen worsens`.split(/\s+/));
const eventVerbs = new Set(`accept accepts adopt adopts assess assesses attract attracts build builds buy buys commit commits complete completes confirm confirms
  deliver delivers deploy deploys earn earns exhaust exhausts exit exits expand expands fund funds gain gains generate generates join joins
  launch launches learn learns meet meets miss misses move moves need needs outgrow outgrows pay pays pivot pivots qualify qualifies
  reach reaches receive receives remain remains renew renews replace replaces require requires retain retains secure secures sell sells
  reassess reassesses settle settles sign signs spend spends start starts submit submits support supports test tests use uses validate validates win wins
  work works cover covers enable enables enter enters struggle struggles take takes
  rebound rebounds convert converts stabilize stabilizes stabilise stabilises
  default defaults return returns arrive arrives clear clears resume resumes
  postpone postpones abandon abandons reject rejects approve approves
  end ends widen widens narrow narrows`.split(/\s+/));
const concreteEvents = new Set([...changeVerbs, ...eventVerbs].flatMap((verb) => [verb,
  ...(verb.endsWith('e') ? [`${verb}d`, `${verb.slice(0, -1)}ing`] : [`${verb}ed`, `${verb}ing`]),
]));

function describesScenarioChange(text) {
  if (genericScenarioSubject.test(text)) return false;
  const [, ...predicate] = text.split(' ');
  return predicate.some((word) => changeVerbs.has(word)) || /\s(?:run|runs|ran) out\b/.test(text);
}

export function scenarioDetailDiagnostics(scenario, strategies, { historicalLanguage = false, legacyWording = false } = {}) {
  const labels = new Set([scenario.type, `${scenario.type} scenario`, ...strategies.flatMap(({ id, title }) => [id, title])].map(normalizedScenarioText));
  const issues = [];
  const add = (code, path, message, strategyId) => issues.push({ code, path, message, strategyId });
  const concrete = (text) => {
    if (!legacyWording && !historicalLanguage &&
        /^(?:some )?(?:things|stuff|something|everything|anything) (?:improve|change|happen|work|go|worsen)\w*\b/.test(text)) return false;
    if (describesScenarioChange(text)) return true;
    if (historicalLanguage || genericScenarioSubject.test(text)) return false;
    const [, ...predicate] = text.split(' ');
    if (/\b(?:some|various|several) (?:things|stuff|details)\b|\b(?:goes well|works out)\b/.test(text)) return false;
    return predicate.some((word) => concreteEvents.has(word)) ||
      /\b(?:is|are|was|were|becomes?|turns?) (?:profitable|unprofitable|overdue|insolvent|understaffed|cash positive|cash negative|fully booked|sold out)\b/.test(text) ||
      /\bmakes? (?:it )?\w+(?: \w+){0,5} (?:harder|easier)\b|\bmakes? it (?:harder|easier) to\b/.test(text);
  };
  const meaningfulOutcome = (text) => {
    const normalized = normalizedScenarioText(text);
    if (!normalized || labels.has(normalized) || /^(?:n a|none|tbd|todo|placeholder|unknown|(?:the )?(?:(?:optimistic|realistic|pessimistic) )?(?:scenario|outcome))$/.test(normalized)) return false;
    const divider = /[:：;,]|\s+[—–-]\s+|[.!?]\s+/.exec(text);
    if (divider) {
      const heading = normalizedScenarioText(text.slice(0, divider.index));
      if (labels.has(heading) || scenarioHeading.test(heading)) {
        const consequence = normalizedScenarioText(text.slice(divider.index + divider[0].length));
        return !labels.has(consequence) && concrete(consequence);
      }
    }
    if (scenarioHeading.test(normalized)) return false;
    return concrete(normalized) || (historicalLanguage && normalized.split(' ').length >= 4);
  };
  if (scenario.evidenceStatus !== 'unavailable' && scenario.outcome !== scenarioOverview(scenario.type, scenario.strategyOutcomes) && !meaningfulOutcome(scenario.outcome ?? '')) add('outcome-detail', 'output.outcome', scenarioOutcomeIssue);
  scenario.strategyOutcomes.forEach((outcome, index) => {
    if (outcome.evidenceStatus === 'unavailable') return;
    const path = `output.strategyOutcomes[${index}]`;
    const withheld = outcome.evidenceGaps?.some((field) => ['outcome', 'repeated-outcome'].includes(field));
    if (withheld && outcome.outcome !== undefined) issues.push({ code: 'structure', message: 'A missing consequence cannot include an outcome.' });
    if (!withheld && !meaningfulOutcome(outcome.outcome ?? '')) add('outcome-detail', `${path}.outcome`, `${path}.outcome must describe a strategy-specific event or consequence.`, outcome.strategyId);
    for (const field of ['assumptions', 'earlyWarnings']) {
      if (!(outcome[field]?.length) || outcome[field].some((item) => {
        const text = normalizedScenarioText(item);
        return labels.has(text) || (text !== 'unknown' && text.split(' ').length < 3) || /^(?:n a|none|assumptions?|early warnings?)$/.test(text);
      })) add('missing-detail', `${path}.${field}`, `${path}.${field} must include a concrete detail or state that it is unknown.`, outcome.strategyId);
    }
  });
  return issues;
}

export function scenarioDetailIssues(scenario, strategies, options) {
  return scenarioDetailDiagnostics(scenario, strategies, options).map(({ message }) => message);
}

function normalizedScenarioText(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function scoreLeaderIds(analyst) {
  const max = Math.max(...analyst.evaluations.map((item) => item.score));
  return analyst.evaluations.filter((item) => item.score === max).map((item) => item.strategyId).sort();
}

function sameSet(actual, expected) {
  return actual.length === expected.length && new Set(actual).size === actual.length && actual.every((value) => expected.includes(value));
}

export function judgeRecommendationIssues(output, { revision, analyst } = {}) {
  const revisedIds = idList(revision?.strategies);
  const allowedIds = [...new Set(revisedIds)];
  const evaluations = Array.isArray(analyst?.evaluations) ? analyst.evaluations : [];
  const evaluationIds = evaluations.map((item) => item.strategyId);
  const issues = [];

  if (duplicates(revisedIds).length) {
    issues.push(`Revised strategy IDs must be unique before Judge selection. Duplicates: ${duplicates(revisedIds).join(', ')}.`);
  }
  if (duplicates(evaluationIds).length) {
    issues.push(`Analyst evaluations must use each strategy ID exactly once. Duplicates: ${duplicates(evaluationIds).join(', ')}.`);
  }
  const missingEvaluations = allowedIds.filter((id) => evaluationIds.filter((evaluationId) => evaluationId === id).length !== 1);
  if (missingEvaluations.length) {
    issues.push(`Every revised strategy must map to exactly one Analyst evaluation. Missing or non-unique evaluations: ${missingEvaluations.join(', ')}.`);
  }
  const extraEvaluations = [...new Set(evaluationIds.filter((id) => !allowedIds.includes(id)))];
  if (extraEvaluations.length) {
    issues.push(`Analyst evaluations contain IDs outside the revised strategy set: ${extraEvaluations.join(', ')}.`);
  }

  const selectedId = output?.recommendedStrategyId;
  if (typeof selectedId !== 'string' || !allowedIds.includes(selectedId)) {
    if (typeof selectedId !== 'string') {
      const received = selectedId === undefined ? 'missing' : selectedId === null ? 'null' : typeof selectedId;
      issues.push(`Judge must return recommendedStrategyId as a string from the allowed revised strategy IDs; received ${received}. Allowed strategy IDs: ${allowedIds.join(', ') || 'none'}.`);
    } else {
      issues.push(`Judge recommended invalid strategy ID "${selectedId}". Allowed strategy IDs: ${allowedIds.join(', ') || 'none'}.`);
    }
  } else {
    const selectedMatches = evaluations.filter((item) => item.strategyId === selectedId);
    if (selectedMatches.length !== 1) {
      issues.push(`Judge recommendation "${selectedId}" must map to exactly one Analyst evaluation; found ${selectedMatches.length}. Allowed strategy IDs: ${allowedIds.join(', ') || 'none'}.`);
    }
  }
  return [...new Set(issues)];
}

function hasFalseTopScoreClaim(output, strategies, leaders, selectedId) {
  const textFields = [
    output.executiveSummary, output.recommendation, output.confidence?.rationale,
    ...(output.reasons ?? []), ...(output.alternatives ?? []).map((item) => item.whyNot),
    output.analystScoreReview?.overrideReason, ...(output.agentDisagreements ?? []).map((item) => item.resolution),
  ].filter(Boolean);
  const assertsTop = /\b(?:highest|top[- ]scoring|highest[- ]scoring|top[- ]ranked|best[- ]scoring)\b.{0,40}\b(?:score|rank|option|strategy)?\b|\b(?:score|scoring)\b.{0,40}\b(?:is|was|has)\s+(?:the\s+)?(?:highest|top)\b/i;
  const negatesTop = /\b(?:not|isn't|is not|doesn't|does not|below|lower than|less than)\b.{0,45}\b(?:highest|top|best)\b/i;
  const genericSelection = /\b(?:(?:recommended|selected|chosen|winning) (?:option|strategy|path)|winner|winning path|final choice)\b/i;
  return textFields.some((textValue) => textValue.split(/[.!?;\n]+/).some((sentence) =>
    sentence.split(/,|\b(?:while|whereas|although|but|yet)\b/i).some((clause) => {
      if (!assertsTop.test(clause) || negatesTop.test(clause)) return false;
      for (const strategy of strategies) {
        const aliases = [strategy.id, strategy.title, strategy.id?.replace(/[-_]+/g, ' ')].filter(Boolean)
          .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        const mentionsStrategy = aliases.some((alias) => new RegExp(`\\b${alias}\\b`, 'i').test(clause));
        if (mentionsStrategy && !leaders.includes(strategy.id)) return true;
      }
      return genericSelection.test(clause) && !leaders.includes(selectedId);
    })),
  );
}

/** Cross-stage checks applied before an agent response can be persisted or handed downstream. */
export function workflowOutputIssues(stage, output, previous = {}, {
  allowLegacyChallengeCoverage = false, allowLegacyObjectiveMismatch = false, allowHistoricalStrategyRows = false,
} = {}) {
  const issues = [];
  const original = previous.strategist?.strategies ?? [];
  const originalIds = idList(original);
  const revised = previous.revision?.strategies ?? [];
  const revisedIds = idList(revised);

  if (!allowHistoricalStrategyRows && ['strategist', 'revision'].includes(stage)) {
    const metadataKey = (key) => key.toLowerCase().replace(/[_-]/g, '');
    const reserved = new Set(Object.keys(outputSchemas[stage].properties).map(metadataKey));
    output.strategies.forEach(({ id }, index) => {
      if (reserved.has(metadataKey(id))) issues.push(`output.strategies[${index}].id is reserved for stage metadata. Supply an actual strategy.`);
    });
  }

  if (stage === 'strategist') {
    const ids = idList(output.strategies);
    if (duplicates(ids).length) issues.push('Strategist must assign a unique ID to every original strategy.');
  }

  if (stage === 'analyst') {
    const ids = output.evaluations.map((item) => item.strategyId);
    if (duplicates(ids).length) issues.push('Analyst must score each original strategy exactly once; duplicate strategy IDs were returned.');
    const missing = originalIds.filter((id) => !ids.includes(id));
    const unknown = ids.filter((id) => !originalIds.includes(id));
    if (missing.length) issues.push(`Analyst omitted original strategies: ${missing.join(', ')}.`);
    if (unknown.length) issues.push(`Analyst referenced unknown strategy IDs: ${[...new Set(unknown)].join(', ')}.`);
  }

  if (stage === 'devilsAdvocate') {
    const unknown = output.challenges.map((item) => item.strategyId).filter((id) => !originalIds.includes(id));
    if (unknown.length) issues.push(`Devil's Advocate referenced unknown strategy IDs: ${[...new Set(unknown)].join(', ')}.`);
    const challengedStrategyIds = new Set(output.challenges.map((item) => item.strategyId).filter((id) => originalIds.includes(id)));
    const missing = originalIds.filter((id) => !challengedStrategyIds.has(id));
    if (missing.length && !allowLegacyChallengeCoverage) issues.push(`Devil's Advocate must challenge every original strategy at least once. Missing: ${missing.join(', ')}.`);
    if (output.challenges.some((item) => !text(item.challengeId, 50))) issues.push("Devil's Advocate challenges require stable challenge IDs before handoff.");
    if (duplicates(output.challenges.map((item) => item.challengeId)).length) issues.push("Devil's Advocate challenge IDs must be unique.");
  }

  if (stage === 'revision') {
    const ids = idList(output.strategies);
    const missing = originalIds.filter((id) => !ids.includes(id));
    const extra = ids.filter((id) => !originalIds.includes(id));
    if (missing.length || extra.length) issues.push(`Strategist revision must preserve the complete original strategy set. Missing: ${missing.join(', ') || 'none'}; unexpected: ${extra.join(', ') || 'none'}.`);
    if (!allowLegacyObjectiveMismatch && (!Array.isArray(output.objectives) || !Array.isArray(previous.strategist?.objectives) ||
        JSON.stringify(output.objectives) !== JSON.stringify(previous.strategist.objectives))) {
      issues.push('Strategist revision must copy the complete original objectives array without changes.');
    }
    const challengeIds = (previous.devilsAdvocate?.challenges ?? []).map((item) => item.challengeId).filter(Boolean);
    const resolutions = output.challengeResolutions ?? [];
    const resolutionIds = resolutions.map((item) => item.challengeId);
    if (duplicates(resolutionIds).length) issues.push('Strategist revision must resolve each challenge only once.');
    if (resolutions.some((item) => item.rationale.trim().length < 16)) issues.push('Strategist revision must give a meaningful reason for accepting or rejecting every challenge.');
    const unresolved = challengeIds.filter((id) => !resolutionIds.includes(id));
    const unknown = resolutionIds.filter((id) => !challengeIds.includes(id));
    if (unresolved.length) issues.push(`Strategist revision did not address challenges: ${unresolved.join(', ')}.`);
    if (unknown.length) issues.push(`Strategist revision referenced unknown challenges: ${[...new Set(unknown)].join(', ')}.`);
  }

  if (stage === 'simulator') {
    issues.push(...placeholderIssues(output));

    const viable = output.viableStrategyIds ?? [];
    const excluded = output.excludedStrategies ?? [];
    const excludedIds = excluded.map((item) => item.strategyId);
    if (!Array.isArray(output.viableStrategyIds) || !Array.isArray(output.excludedStrategies)) issues.push('Simulator must identify viable strategies and explain any exclusions.');
    if (duplicates(viable).length || duplicates(excludedIds).length) issues.push('Simulator strategy viability lists must not contain duplicate IDs.');
    if (viable.some((id) => !revisedIds.includes(id)) || excludedIds.some((id) => !revisedIds.includes(id))) issues.push('Simulator referenced a strategy that was not preserved by revision.');
    if (!sameSet([...viable, ...excludedIds], revisedIds)) issues.push('Simulator must simulate every viable revised strategy and give a reason for every excluded strategy.');
    if (excluded.some((item) => item.reason.trim().length < 20)) issues.push('Simulator must explain each strategy exclusion with a meaningful reason.');
    if (!viable.includes(output.strongestOption)) issues.push('Simulator strongestOption must identify one of its viable strategies.');
    for (const scenario of output.scenarios) {
      const outcomes = scenario.strategyOutcomes ?? [];
      const ids = outcomes.map((item) => item.strategyId);
      if (duplicates(ids).length) issues.push(`Simulator ${scenario.type} scenario repeats a strategy outcome.`);
      if (!sameSet(ids, viable)) issues.push(`Simulator ${scenario.type} scenario must include one linked outcome for every viable strategy.`);
    }
  }

  if (stage === 'judge') {
    if (isDeepStrictEqual(output, insufficientJudge)) return issues;
    const chosenId = output.recommendedStrategyId;
    issues.push(...judgeRecommendationIssues(output, { revision: previous.revision, analyst: previous.analyst }));
    const alternativeIds = output.alternatives.map((item) => item.strategyId);
    const expectedAlternatives = revisedIds.filter((id) => id !== chosenId);
    if (duplicates(alternativeIds).length || !sameSet(alternativeIds, expectedAlternatives)) issues.push('Judge must explain every revised alternative exactly once and must not reference unknown IDs.');

    const evaluations = previous.analyst?.evaluations ?? [];
    const leaders = previous.analyst ? scoreLeaderIds(previous.analyst) : [];
    const review = output.analystScoreReview;
    if (!review) issues.push('Judge must include an Analyst score review.');
    else {
      if (!sameSet(review.topScoringStrategyIds ?? [], leaders)) issues.push(`Judge score review must identify the Analyst top score leader(s): ${leaders.join(', ')}.`);
      if (review.selectedStrategyId !== chosenId) issues.push('Judge score review selectedStrategyId must match the final recommendation.');
      const selectedMatches = evaluations.filter((item) => item.strategyId === chosenId);
      if (selectedMatches.length === 1 && review.selectedScore !== selectedMatches[0].score) issues.push('Judge score review must use the selected strategy’s actual Analyst score.');
      const expectedRanking = rankAnalystEvaluations(evaluations);
      const suppliedRanking = review.ranking ?? [];
      if (suppliedRanking.length !== expectedRanking.length || suppliedRanking.some((item, index) =>
        item.strategyId !== expectedRanking[index]?.strategyId || item.score !== expectedRanking[index]?.score || item.rank !== expectedRanking[index]?.rank)) {
        issues.push('Judge score review ranking must reproduce the Analyst scores and their deterministic descending order.');
      }
      if (leaders.length && !leaders.includes(chosenId) && (typeof review.overrideReason !== 'string' || review.overrideReason.trim().length < 24)) {
        issues.push('Judge must explain an Analyst ranking override in at least 24 characters.');
      }
    }
    if (leaders.length && hasFalseTopScoreClaim(output, revised, leaders, chosenId)) {
      issues.push('Judge narrative claims a lower-scored strategy has the highest score; correct the claim and explain any recommendation override.');
    }

    const candidates = [
      { stage: 'strategist', ids: previous.strategist ? [previous.strategist.recommendedStrategyId] : [] },
      { stage: 'analyst', ids: leaders },
      { stage: 'revision', ids: previous.revision ? [previous.revision.recommendedStrategyId] : [] },
      { stage: 'simulator', ids: previous.simulator ? [previous.simulator.strongestOption] : [] },
    ].filter((item) => item.ids.length && !item.ids.includes(chosenId));
    const disagreements = output.agentDisagreements ?? [];
    if (!Array.isArray(output.agentDisagreements)) issues.push('Judge must account for disagreements with earlier agent positions.');
    if (duplicates(disagreements.map((item) => item.stage)).length || disagreements.length !== candidates.length) {
      issues.push('Judge must include exactly one explanation for each agent disagreement.');
    }
    for (const candidate of candidates) {
      const explanation = disagreements.find((item) => item.stage === candidate.stage);
      if (!explanation || !sameSet(explanation.preferredStrategyIds ?? [], candidate.ids) || explanation.resolution.trim().length < 20) {
        issues.push(`Judge must explain why ${candidate.stage} favored ${candidate.ids.join(', ')} over ${chosenId}.`);
      }
    }
    if (disagreements.some((item) => !candidates.some((candidate) => candidate.stage === item.stage))) issues.push('Judge included a disagreement that is not present in the preceding agent outputs.');
  }

  return [...new Set(issues)].slice(0, 30);
}

/** Strict integrity checks for new records; legacy records remain readable without migration. */
export function decisionIntegrityIssues(record, options = {}) {
  if (record.integrityVersion === undefined) return [];
  if (![2, 3, 4, 5, 6, 7].includes(record.integrityVersion)) return ['Unsupported decision integrity version.'];
  const issues = [];
  const historicalLanguage = options.allowHistoricalScenarioLanguage && record.scenarioValidationVersion === undefined;
  const sequence = ['strategist', 'analyst', 'devilsAdvocate', 'revision', 'simulator', 'judge'];
  const outputs = {};
  for (const stage of sequence) {
    const saved = record.stages?.[stage];
    if (saved?.status !== 'completed') continue;
    const crossIssues = workflowOutputIssues(stage, saved.output, outputs, options);
    if (crossIssues.length) issues.push(...crossIssues.map((issue) => `stages.${stage}: ${issue}`));
    outputs[stage] = saved.output;
  }
  if (record.integrityVersion >= 4) {
    const expected = evaluateDecision(record, outputs);
    if (!isDeepStrictEqual(record.assessment, expected)) issues.push('Saved decision assessment must match the supplied inputs and validated stage outputs.');
    if (outputs.simulator?.excludedStrategies?.length) issues.push('Phase 1 scenarios must cover all revised strategies.');
    const abstained = isDeepStrictEqual(outputs.judge, insufficientJudge);
    if (outputs.judge && abstained !== (expected.recommendation?.status === 'insufficient')) issues.push('Judge selection must match available evidence.');
    if (outputs.judge && !abstained && (!eligibleRecommendationIds(expected).includes(outputs.judge.recommendedStrategyId) || judgeComplianceIssues(outputs.judge, expected, outputs.judge.recommendedStrategyId).length)) {
      issues.push('Judge recommendation must respect the hard constraint assessment.');
    }
    if (record.integrityVersion >= 5) {
      const legacyWording = (record.scenarioValidationVersion ?? 0) < 3;
      for (const scenario of outputs.simulator?.scenarios ?? []) issues.push(...scenarioDetailIssues(scenario, outputs.revision?.strategies ?? [], { historicalLanguage, legacyWording }));
      if (outputs.judge && outputs.analyst) issues.push(...judgeAlternativeScoreIssues(outputs.judge.alternatives, outputs.judge.recommendedStrategyId, outputs.analyst));
    }
    if (record.integrityVersion >= 6 && outputs.judge && !abstained && outputs.analyst) {
      issues.push(...authoritativeJudgeIssues(outputs.judge, expected, outputs.analyst));
    }
    if (record.integrityVersion >= 7) {
      if (expected.scenarioGaps) {
        if (![3, 4].includes(record.scenarioValidationVersion)) issues.push('Unavailable scenarios require the partial-evidence contract.');
        issues.push(...agentOutputIssues('simulator', outputs.simulator));
      }
      const scenarios = outputs.simulator?.scenarios ?? [];
      if (scenarios.some(({ type }, index) => type !== ['optimistic', 'realistic', 'pessimistic'][index])) {
        issues.push('Simulator scenarios must use optimistic, realistic, pessimistic order.');
      }
      for (const [index, scenario] of scenarios.entries()) {
        if (record.scenarioValidationVersion !== 4 && scenario.strategyOutcomes.some((row) => row.evidenceGaps)) issues.push('Field gaps require scenario version 4.');
        if (record.scenarioValidationVersion === 4 && (scenario.outcome !== scenarioOverview(scenario.type, scenario.strategyOutcomes) ||
            [scenario.assumptions, scenario.consequences, scenario.earlyWarnings].some((items) => items?.length))) {
          issues.push('Scenario overview must match the validated rows.');
        }
        issues.push(...scenarioConsistencyIssues(scenario, outputs.revision?.strategies ?? [],
          scenarioComparisonInputs(scenarios.slice(0, index), expected), expected, { historicalLanguage }));
      }
      if (outputs.judge?.agentDisagreements?.some(({ resolution }) => !completeDisagreement(resolution))) {
        issues.push('Judge disagreements must finish their evidence-based explanations.');
      }
    }
  }
  if (record.stages?.revision?.status === 'completed') {
    const originalIds = idList(record.stages.strategist?.output?.strategies);
    const revisedIds = idList(record.stages.revision.output?.strategies);
    const tracking = record.strategyTracking;
    if (!tracking || !sameSet(tracking.originalStrategyIds ?? [], originalIds) || !sameSet(tracking.revisedStrategyIds ?? [], revisedIds)) {
      issues.push('strategyTracking must retain the exact original and revised strategy ID sets.');
    } else if (!Array.isArray(tracking.lineage) || tracking.lineage.length !== originalIds.length || !sameSet(tracking.lineage.map((item) => item.originalId), originalIds) || tracking.lineage.some((item) => item.originalId !== item.revisedId || !originalIds.includes(item.originalId))) {
      issues.push('strategyTracking lineage must map each preserved original ID to the same revised ID exactly once.');
    }
  }
  if (record.status === 'completed') {
    const report = record.report;
    const original = idList(record.stages?.strategist?.output?.strategies);
    const revised = idList(record.stages?.revision?.output?.strategies);
    if (!report || !sameSet(idList(report.originalStrategies), original) || !sameSet(idList(report.revisedStrategies), revised)) {
      issues.push('Completed report must contain every original and revised strategy.');
    }
    const scoreIds = report?.comparativeScores?.map((item) => item.strategyId) ?? [];
    if (!sameSet(scoreIds, original)) issues.push('Completed report comparative scores must cover every original strategy exactly once.');
    const expectedScores = rankAnalystEvaluations(record.stages?.analyst?.output?.evaluations ?? []);
    const reportScores = report?.comparativeScores ?? [];
    if (reportScores.length !== expectedScores.length || reportScores.some((item, index) => item.strategyId !== expectedScores[index]?.strategyId || item.score !== expectedScores[index]?.score || item.rank !== expectedScores[index]?.rank)) {
      issues.push('Completed report comparative scores must match the Analyst scores and deterministic ranking.');
    }
    if (!sameSet(idList(report?.scenarioAnalysis?.viableStrategyIds), record.stages?.simulator?.output?.viableStrategyIds ?? [])) {
      issues.push('Completed report scenario analysis must match the simulator’s viable strategies.');
    }
    if (JSON.stringify(report?.scenarioAnalysis) !== JSON.stringify(record.stages?.simulator?.output)) issues.push('Completed report scenarios must use the same simulation data as the Simulator stage.');
    const revisionResolutions = record.stages?.revision?.output?.challengeResolutions ?? [];
    const reportResolutions = report?.challengeResolutions ?? [];
    if (!sameSet(reportResolutions.map((item) => item.challengeId), revisionResolutions.map((item) => item.challengeId)) || reportResolutions.some((item) => {
      const resolution = revisionResolutions.find((candidate) => candidate.challengeId === item.challengeId);
      return !resolution || item.disposition !== resolution.disposition || item.rationale !== resolution.rationale ||
        item.mitigationStatus !== resolution.mitigationStatus || item.mitigationEvidence !== resolution.mitigationEvidence;
    })) issues.push('Completed report challenge decisions must match the revision stage.');
    if (record.report?.recommendedStrategyId !== record.stages?.judge?.output?.recommendedStrategyId) issues.push('Completed report recommendation must match the validated Judge output.');
    if (record.integrityVersion >= 4 && (!outputs.judge || Object.entries(outputs.judge).some(([key, value]) => !isDeepStrictEqual(report?.[key], value)))) {
      issues.push('Completed report narrative and evidence rating must match the validated Judge output.');
    }
  }
  return [...new Set(issues)].slice(0, 30);
}

export function authoritativeJudgeIssues(output, assessment, analyst) {
  const targets = judgeRequirementTargets(assessment, output.recommendedStrategyId);
  const leaders = scoreLeaderIds(analyst);
  const partial = partialJudgeSummary(assessment, output.recommendedStrategyId, rankAnalystEvaluations(analyst.evaluations));
  return [
    ...(partial ? Object.entries(partial).filter(([key, value]) => !isDeepStrictEqual(output[key], value))
      .map(([key]) => `Judge ${key} must reflect unavailable scenario evidence and withhold a rating.`)
      : output.confidence?.level === 'unavailable' ? ['Judge must supply a rating when scenario evidence is complete.'] : []),
    ...(leaders.includes(output.recommendedStrategyId) && output.analystScoreReview?.overrideReason?.trim()
      ? ['Judge must leave the override reason empty for any Analyst top scorer.'] : []),
    ...(!isDeepStrictEqual(output.requirementTargets, targets)
      ? ['Judge action targets must match the deterministic requirement checks for the selected strategy.'] : []),
    ...(targets.length && !output.actionPlan?.some((item) => item.requirementId)
      ? ['Judge action plan must reference a recorded requirement.'] : []),
    ...judgeRequirementNarrativeIssues(output, assessment.requirements),
    ...judgeActionIssues(output.actionPlan ?? [], targets),
  ];
}
