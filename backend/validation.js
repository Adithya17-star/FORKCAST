import { outputSchemas } from './agents/schemas.js';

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
  return { ok: errors.length === 0, errors };
}

export function validateSettings(input) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['Request body must be a JSON object.'] };
  if (input.ollamaBaseUrl !== undefined) {
    try {
      const url = new URL(input.ollamaBaseUrl);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error();
    } catch { errors.push('Ollama URL must be a valid HTTP(S) base URL without credentials, query, or fragment.'); }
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
  const issues = [];
  const fail = (message) => issues.push(`${field} ${message}`);
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${field} must be an object`];
    for (const key of schema.required ?? []) if (!(key in value)) issues.push(`${field}.${key} is required`);
    for (const [key, item] of Object.entries(value)) {
      if (!(key in schema.properties)) {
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
  } else if (schema.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return [`${field} must be a number`];
    if (schema.minimum !== undefined && value < schema.minimum) fail(`must be at least ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) fail(`must be at most ${schema.maximum}`);
  }
  return issues;
}

function placeholderIssues(value, field = 'output', issues = []) {
  if (typeof value === 'string') {
    if (/^(?:\.{3,}|…+|todo|tbd|placeholder|sample text)$/i.test(value.trim())) {
      issues.push(`${field} is unresolved placeholder text; provide decision-specific content.`);
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => placeholderIssues(item, `${field}[${index}]`, issues));
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) placeholderIssues(item, `${field}.${key}`, issues);
  }
  return issues;
}

export function agentOutputIssues(stage, value, { allowPlaceholders = false } = {}) {
  const schema = outputSchemas[stage];
  if (!schema) return [`Unknown agent stage: ${stage}`];
  const issues = schemaIssues(schema, value);
  if (!allowPlaceholders) issues.push(...placeholderIssues(value));
  if (issues.length) return issues.slice(0, 30);
  if (['strategist', 'revision'].includes(stage)) {
    const ids = idList(value.strategies);
    if (duplicates(ids).length) issues.push('output.strategies must use unique IDs');
    if (!ids.includes(value.recommendedStrategyId)) issues.push('output.recommendedStrategyId must refer to an available strategy');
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

export function rankAnalystEvaluations(evaluations = []) {
  let lastScore;
  let lastRank = 0;
  return [...evaluations].sort((a, b) => b.score - a.score || a.strategyId.localeCompare(b.strategyId)).map((item, index) => {
    if (item.score !== lastScore) lastRank = index + 1;
    lastScore = item.score;
    return { strategyId: item.strategyId, score: item.score, rank: lastRank };
  });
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
export function workflowOutputIssues(stage, output, previous = {}, { allowLegacyChallengeCoverage = false } = {}) {
  const issues = [];
  const original = previous.strategist?.strategies ?? [];
  const originalIds = idList(original);
  const revised = previous.revision?.strategies ?? [];
  const revisedIds = idList(revised);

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
  if (record.integrityVersion !== 2) return ['Unsupported decision integrity version.'];
  const issues = [];
  const sequence = ['strategist', 'analyst', 'devilsAdvocate', 'revision', 'simulator', 'judge'];
  const outputs = {};
  for (const stage of sequence) {
    const saved = record.stages?.[stage];
    if (saved?.status !== 'completed') continue;
    const crossIssues = workflowOutputIssues(stage, saved.output, outputs, options);
    if (crossIssues.length) issues.push(...crossIssues.map((issue) => `stages.${stage}: ${issue}`));
    outputs[stage] = saved.output;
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
      return !resolution || item.disposition !== resolution.disposition || item.rationale !== resolution.rationale;
    })) issues.push('Completed report challenge decisions must match the revision stage.');
    if (record.report?.recommendedStrategyId !== record.stages?.judge?.output?.recommendedStrategyId) issues.push('Completed report recommendation must match the validated Judge output.');
  }
  return [...new Set(issues)].slice(0, 30);
}
