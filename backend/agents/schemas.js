const string = (maxLength = 1200, minLength = 1) => ({ type: 'string', minLength, maxLength });
const stringList = (maxItems = 12) => ({ type: 'array', maxItems, items: string(1000) });
const object = (properties, optional = []) => ({
  type: 'object', properties,
  required: Object.keys(properties).filter((key) => !optional.includes(key)),
  additionalProperties: false,
});
const array = (items, minItems = 0, maxItems = 12) => ({ type: 'array', minItems, maxItems, items });
const strategyId = string(50);
const numberScore = { type: 'integer', minimum: 0, maximum: 100 };
const confidenceScore = { type: 'number', minimum: 0, maximum: 1 };
const metric = { ...string(48), pattern: '^[a-z][a-z0-9_]*$' };
const quantity = { type: 'number', minimum: -1e12, maximum: 1e12 };
const measurementFields = {
  metric, value: quantity,
  unit: { ...string(24), pattern: '^[A-Za-z%][A-Za-z0-9%/_-]*$' },
  month: { type: 'integer', minimum: 1, maximum: 600 },
};
const operator = { type: 'string', enum: ['>=', '>', '<=', '<', '='] };
const measurement = object(measurementFields, ['month']);
const projection = object({ ...measurementFields, basis: string(300) }, ['month']);
const cashFields = ['cashReceipts', 'additionalExpenses', 'fundingReceived', 'debtProceeds', 'debtRepayments', 'recognizedRevenue'];
const cashFlows = array(object({
  month: measurementFields.month, unit: measurementFields.unit, basis: string(300, 12),
  ...Object.fromEntries(cashFields.map((field) => [field, { ...quantity, minimum: 0 }])),
}, cashFields), 0, 8);
const calculation = object({
  operation: { type: 'string', enum: ['add', 'subtract', 'multiply', 'divide'] },
  operands: array(quantity, 2, 2), result: quantity, unit: measurementFields.unit,
}, ['unit']);
const scenarioProjection = object({
  ...projection.properties,
  change: object({ delta: quantity, explanation: string(300, 12) }),
}, ['month', 'change']);
export const decisionMeasuresSchema = object({
  facts: array(measurement, 0, 12),
  requirements: array(object({
    ...measurementFields, id: metric, label: string(160), operator,
    kind: { type: 'string', enum: ['hard', 'objective'] },
    scope: { type: 'string', enum: ['strategy', 'baseline'] },
  }, ['month', 'scope']), 0, 12),
}, ['facts', 'requirements']);

const strategy = {
  ...object({
    id: { ...strategyId, pattern: '^[a-zA-Z0-9_-]+$' },
    title: string(160), description: string(1200), rationale: string(1200), tradeoffs: stringList(),
    projections: array(projection, 0, 8),
    cashFlows,
    activities: array(string(90, 3), 0, 4),
  }),
  required: ['id', 'title', 'description', 'rationale'],
};
const strategies = () => array(strategy, 2, 6);
const commonStrategy = () => ({
  objectives: stringList(), strategies: strategies(),
  recommendedStrategyId: strategyId,
  confidence: { type: 'number', minimum: 0, maximum: 1 }, knownFacts: stringList(), assumptions: stringList(),
});

const challenge = object({
  strategyId, weakness: string(), failureCondition: string(), counterargument: string(), mitigation: string(),
  challengeId: string(50),
  calculations: array(calculation, 0, 4),
}, ['challengeId', 'calculations']);
const challengeResolution = object({
  challengeId: string(50), disposition: { type: 'string', enum: ['accepted', 'rejected'] }, rationale: string(1600),
  mitigationStatus: { type: 'string', enum: ['resolved', 'partially_mitigated', 'unresolved', 'deferred'] },
  mitigationEvidence: string(400),
}, ['mitigationStatus', 'mitigationEvidence']);
const strategyOutcome = object({
  strategyId, outcome: string(1800), assumptions: stringList(), consequences: stringList(), earlyWarnings: stringList(),
  projections: array(scenarioProjection, 0, 8),
  cashFlows,
  risks: array(string(240), 1, 3),
  sharedActivities: array(object({ strategyId, activity: string(160), relationship: string(320, 20) }), 0, 4),
  unchangedProjections: array(object({
    metric, unit: measurementFields.unit, month: measurementFields.month,
    assumptionIndex: { type: 'integer', minimum: 0, maximum: 11 }, explanation: string(360, 20),
  }, ['month']), 0, 8),
}, ['projections', 'cashFlows', 'risks', 'sharedActivities', 'unchangedProjections']);
const providerScenario = object({
  type: { type: 'string', enum: ['optimistic', 'realistic', 'pessimistic'] }, outcome: string(1800),
  assumptions: stringList(), consequences: stringList(), earlyWarnings: stringList(),
  strategyOutcomes: array(strategyOutcome, 0, 6),
});
// Only the application can mark evidence unavailable. The provider must still
// return the complete shape, and unavailable rows cannot carry any claims.
const unavailable = { type: 'string', enum: ['unavailable'] };
export function assembledScenarioSchema(providerSchema) {
  const complete = structuredClone(providerSchema);
  const { type, strategyOutcomes } = complete.properties;
  const row = strategyOutcomes.items;
  row.properties.evidenceGaps = array({ type: 'string', enum: [
    'outcome', 'repeated-outcome', 'measurement', 'cash', 'assumptions', 'earlyWarnings', 'consequences', 'risks', 'sharedActivities', 'unchangedProjections',
  ] }, 1, 10);
  row.required = row.required.filter((key) => key !== 'outcome');
  strategyOutcomes.items = { anyOf: [row, object({ strategyId: row.properties.strategyId, evidenceStatus: unavailable })] };
  return { anyOf: [complete, object({ type, evidenceStatus: unavailable, strategyOutcomes })] };
}

export const withheldConfidenceSchema = object({ level: unavailable, rationale: string() });
const excludedStrategy = object({ strategyId, reason: string(1600) });
const comparativeScore = object({ strategyId, score: numberScore, rank: { type: 'number', minimum: 1, maximum: 6 } });
const scoreReview = object({
  topScoringStrategyIds: stringList(6), selectedStrategyId: strategyId, selectedScore: numberScore,
  overrideReason: string(1600, 0), ranking: array(comparativeScore, 0, 6),
}, ['ranking']);
const judgeScoreReview = object({
  topScoringStrategyIds: stringList(6), selectedStrategyId: strategyId, selectedScore: numberScore,
  overrideReason: string(1600, 0), ranking: array(comparativeScore, 0, 6),
}, ['topScoringStrategyIds', 'selectedStrategyId', 'selectedScore', 'overrideReason', 'ranking']);
const actionPlanItem = object({
  timeframe: string(80), action: string(1000), requirementId: metric,
  source: { type: 'string', enum: ['requirement_check'] },
}, ['requirementId', 'source']);
const requirementTarget = object({
  requirementId: metric, label: string(12000), metric, kind: { type: 'string', enum: ['hard', 'objective'] },
  operator, unit: measurementFields.unit, month: measurementFields.month, target: quantity,
  basis: { type: 'string', enum: ['baseline', 'revision', 'realistic'] },
  status: { type: 'string', enum: ['unknown', 'violated', 'satisfied'] },
  assessedValue: quantity,
  difference: object({
    kind: { type: 'string', enum: ['shortfall', 'surplus', 'excess', 'headroom', 'strict_boundary', 'at_target'] },
    value: { type: 'number', minimum: 0, maximum: 2e12 },
  }),
}, ['month', 'assessedValue', 'difference']);
const agentDisagreement = object({
  stage: { type: 'string', enum: ['strategist', 'analyst', 'revision', 'simulator'] },
  preferredStrategyIds: stringList(6), resolution: string(1600),
});
const strategyTracking = object({
  originalStrategyIds: stringList(6), revisedStrategyIds: stringList(6),
  lineage: array(object({ originalId: strategyId, revisedId: strategyId }), 2, 6),
});

const simulatorSchema = object({
  scenarios: array(assembledScenarioSchema(providerScenario), 3, 3),
  strongestOption: strategyId, fragilityFactors: stringList(),
  viableStrategyIds: stringList(6), excludedStrategies: array(excludedStrategy, 0, 6),
});

const judgeProperties = {
  executiveSummary: string(2500), recommendedStrategyId: strategyId, recommendation: string(3000),
  confidence: object({ level: { type: 'string', enum: ['low', 'medium', 'high'] }, score: confidenceScore, rationale: string() }),
  reasons: stringList(), alternatives: array(object({ strategyId, whyNot: string() }), 0, 6),
  riskAnalysis: array(object({ risk: string(), severity: { type: 'string', enum: ['low', 'medium', 'high', 'unspecified'] }, mitigation: string() }), 0, 12),
  assumptions: stringList(), uncertainties: stringList(), actionPlan: array(actionPlanItem, 1, 12),
  requirementTargets: { type: 'array', items: requirementTarget },
  analystScoreReview: judgeScoreReview,
  agentDisagreements: array(agentDisagreement, 0, 4),
};
const researchSource = object({
  title: string(180),
  url: string(1000),
  domain: string(100),
  snippet: string(450, 0),
  contentStatus: {
    type: 'string',
    enum: ['retrieved', 'insufficient_content', 'retrieval_failed', 'http_error', 'redirect_not_followed', 'unsupported_content_type', 'rejected_url'],
  },
  content: string(12000, 0),
}, ['contentStatus', 'content']);
const researchReport = object({
  status: { type: 'string', enum: ['available', 'unavailable', 'no_results'] },
  retrievedAt: string(50),
  note: string(300),
  sources: array(researchSource, 0, 5),
});
const reportProperties = {
  ...judgeProperties,
  research: researchReport,
  analystScoreReview: scoreReview,
  originalStrategies: strategies(), revisedStrategies: strategies(), comparativeScores: array(comparativeScore, 2, 6),
  strategyTracking,
  challengeResolutions: array(object({
    ...challengeResolution.properties, strategyId, challenge: string(), failureCondition: string(), mitigation: string(),
  }, ['mitigationStatus', 'mitigationEvidence']), 1, 12),
  scenarioAnalysis: simulatorSchema,
};
const reportOnlyFields = ['originalStrategies', 'revisedStrategies', 'comparativeScores', 'strategyTracking', 'challengeResolutions', 'scenarioAnalysis', 'research'];

export const outputSchemas = {
  strategist: object(commonStrategy()),
  analyst: object({
    evaluations: array(object({
      strategyId, strengths: stringList(), opportunities: stringList(), risks: stringList(),
      assumptions: stringList(), unknowns: stringList(), score: numberScore,
      projections: array(projection, 0, 8),
      cashFlows,
    }, ['projections', 'cashFlows']), 2, 6),
    keyUnknowns: stringList(), comparisons: stringList(),
    numericalComparisons: array(object({
      leftStrategyId: strategyId, rightStrategyId: strategyId, metric, operator,
      unit: measurementFields.unit, month: measurementFields.month,
    }, ['month']), 0, 12),
  }, ['numericalComparisons']),
  devilsAdvocate: object({
    challenges: array(challenge, 1, 12),
    blindSpots: stringList(),
    alternativeInterpretation: string(2000),
    assumptionsToTest: stringList(),
  }),
  revision: object({
    ...commonStrategy(), responseToCriticism: string(2000),
    challengeResolutions: array(challengeResolution, 0, 12),
  }, ['challengeResolutions']),
  simulator: simulatorSchema,
  judge: object(judgeProperties, ['analystScoreReview', 'agentDisagreements', 'requirementTargets']),
  report: object(reportProperties, ['analystScoreReview', 'agentDisagreements', 'requirementTargets', ...reportOnlyFields]),
};

export function judgeSchemaForStrategyIds(strategyIds) {
  if (!Array.isArray(strategyIds) || strategyIds.length < 2 || strategyIds.length > 6 ||
      strategyIds.some((id) => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,50}$/.test(id)) ||
      new Set(strategyIds).size !== strategyIds.length) {
    throw new TypeError('Judge schema requires 2–6 unique revised strategy IDs.');
  }

  const schema = structuredClone(outputSchemas.judge);
  schema.properties.recommendedStrategyId.enum = [...strategyIds];
  return schema;
}

function validateDynamicIds(ids, label, max = 6) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > max ||
      ids.some((id) => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,50}$/.test(id)) ||
      new Set(ids).size !== ids.length) {
    throw new TypeError(`${label} requires 1–${max} unique IDs.`);
  }
}

/** A decision-scoped schema for revising one original strategy at a time. */
export function revisionStrategySchemaForId(strategyId) {
  validateDynamicIds([strategyId], 'Revision strategy schema');
  const schema = structuredClone(outputSchemas.revision.properties.strategies.items);
  schema.properties.id.enum = [strategyId];
  if (!schema.required.includes('tradeoffs')) schema.required.push('tradeoffs');
  return schema;
}

/** Decision-scoped schema for selecting an original strategy and calibrating confidence. */
export function revisionRecommendationMetadataSchemaForStrategyIds(strategyIds) {
  validateDynamicIds(strategyIds, 'Revision recommendation metadata schema');
  const source = outputSchemas.revision.properties;
  const properties = Object.fromEntries(['recommendedStrategyId', 'confidence']
    .map((key) => [key, structuredClone(source[key])]));
  properties.recommendedStrategyId.enum = [...strategyIds];
  return {
    type: 'object', properties,
    required: Object.keys(properties), additionalProperties: false,
  };
}

/** Small schema for decision-grounded facts and assumptions. */
export function revisionEvidenceMetadataSchema() {
  const source = outputSchemas.revision.properties;
  const properties = Object.fromEntries(['knownFacts', 'assumptions']
    .map((key) => [key, structuredClone(source[key])]));
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

/** Small schema for the decision-wide response to Devil's Advocate criticism. */
export function revisionCriticismResponseSchema() {
  const properties = { responseToCriticism: structuredClone(outputSchemas.revision.properties.responseToCriticism) };
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

/** A bounded Devil's Advocate challenge batch for exact strategy IDs. */
export function devilsAdvocateChallengeSchemaForStrategyIds(strategyIds, { includeCalculations = false } = {}) {
  validateDynamicIds(strategyIds, 'Devil’s Advocate challenge schema');
  const source = outputSchemas.devilsAdvocate.properties.challenges;
  const item = structuredClone(source.items);
  item.properties.strategyId.enum = [...strategyIds];
  // Challenge IDs are assigned deterministically when the validated segment is assembled.
  delete item.properties.challengeId;
  if (!includeCalculations) delete item.properties.calculations;
  item.required = item.required.filter((key) => key !== 'challengeId');
  return {
    type: 'object',
    properties: {
      challenges: { type: 'array', minItems: strategyIds.length, maxItems: strategyIds.length, items: item },
    },
    required: ['challenges'],
    additionalProperties: false,
  };
}

/** Decision-wide Devil's Advocate fields, generated separately from strategy challenges. */
export function devilsAdvocateMetadataSchema() {
  const source = outputSchemas.devilsAdvocate.properties;
  const properties = Object.fromEntries(['blindSpots', 'alternativeInterpretation', 'assumptionsToTest']
    .map((key) => [key, structuredClone(source[key])]));
  properties.blindSpots.maxItems = 3;
  properties.blindSpots.items.maxLength = 180;
  properties.alternativeInterpretation.maxLength = 500;
  properties.assumptionsToTest.maxItems = 3;
  properties.assumptionsToTest.items.maxLength = 180;
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

/** Decision-scoped viability classification for the Simulator. */
export function simulatorClassificationSchemaForStrategyIds(strategyIds) {
  validateDynamicIds(strategyIds, 'Simulator classification schema');
  const id = { type: 'string', minLength: 1, maxLength: 50, enum: [...strategyIds] };
  const excluded = structuredClone(outputSchemas.simulator.properties.excludedStrategies.items);
  excluded.properties.strategyId = structuredClone(id);
  excluded.properties.reason.minLength = 20;
  return {
    type: 'object',
    properties: {
      viableStrategyIds: { type: 'array', minItems: 1, maxItems: strategyIds.length, items: structuredClone(id) },
      excludedStrategies: { type: 'array', minItems: 0, maxItems: strategyIds.length, items: excluded },
      strongestOption: structuredClone(id),
      fragilityFactors: structuredClone(outputSchemas.simulator.properties.fragilityFactors),
    },
    required: ['viableStrategyIds', 'excludedStrategies', 'strongestOption', 'fragilityFactors'],
    additionalProperties: false,
  };
}

/** A single scenario whose outcomes are constrained to the classified viable IDs. */
export function simulatorScenarioSchemaForType(viableStrategyIds, scenarioType, { requireDetails = false } = {}) {
  validateDynamicIds(viableStrategyIds, 'Simulator scenario schema');
  if (!['optimistic', 'realistic', 'pessimistic'].includes(scenarioType)) throw new TypeError('Simulator scenario type is invalid.');
  const scenario = structuredClone(providerScenario);
  scenario.properties.type.enum = [scenarioType];
  scenario.properties.strategyOutcomes.minItems = viableStrategyIds.length;
  scenario.properties.strategyOutcomes.maxItems = viableStrategyIds.length;
  if (requireDetails) {
    const details = scenario.properties.strategyOutcomes.items.properties;
    details.assumptions.minItems = 1;
    details.earlyWarnings.minItems = 1;
  }
  scenario.properties.strategyOutcomes.items.properties.strategyId.enum = [...viableStrategyIds];
  return scenario;
}

export function simulatorOutcomeRepairSchema() {
  return object({ outcome: structuredClone(providerScenario.properties.outcome) });
}

/** Judge selection and its required Analyst override explanation, when needed. */
export function judgeSelectionSchemaForStrategyIds(strategyIds) {
  validateDynamicIds(strategyIds, 'Judge selection schema');
  const properties = {
    recommendedStrategyId: structuredClone(outputSchemas.judge.properties.recommendedStrategyId),
    overrideReason: structuredClone(outputSchemas.judge.properties.analystScoreReview.properties.overrideReason),
  };
  properties.recommendedStrategyId.enum = [...strategyIds];
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

/** Judge decision headline fields, separated from confidence and supporting reasons. */
export function judgeSummarySchema() {
  const source = outputSchemas.judge.properties;
  const properties = Object.fromEntries(
    ['executiveSummary', 'recommendation'].map((key) => [
      key,
      {
        ...structuredClone(source[key]),
        maxLength: 500,
      },
    ]),
  );

  return {
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

/** Judge calibration and evidence reasons, generated independently of the headline text. */
export function judgeConfidenceReasonsSchema() {
  const source = outputSchemas.judge.properties;
  const properties = Object.fromEntries(['confidence', 'reasons']
    .map((key) => [key, structuredClone(source[key])]));
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

export function judgeAlternativesSchemaForStrategyIds(strategyIds, recommendedStrategyId) {
  validateDynamicIds(strategyIds, 'Judge alternatives schema');
  if (!strategyIds.includes(recommendedStrategyId)) throw new TypeError('Judge alternatives require an allowed recommendation ID.');
  const alternatives = strategyIds.filter((id) => id !== recommendedStrategyId);
  const item = structuredClone(outputSchemas.judge.properties.alternatives.items);
  item.properties.strategyId.enum = [...alternatives];
  return {
    type: 'object',
    properties: { alternatives: { type: 'array', minItems: alternatives.length, maxItems: alternatives.length, items: item } },
    required: ['alternatives'], additionalProperties: false,
  };
}

export function judgeRiskAnalysisSchema() {
  return { type: 'object', properties: { riskAnalysis: structuredClone(outputSchemas.judge.properties.riskAnalysis) }, required: ['riskAnalysis'], additionalProperties: false };
}

export function judgeAssumptionsSchema() {
  const properties = Object.fromEntries(['assumptions', 'uncertainties'].map((key) => [key, structuredClone(outputSchemas.judge.properties[key])]));
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

export function judgeActionPlanSchema(requirementIds = []) {
  const actionPlan = structuredClone(outputSchemas.judge.properties.actionPlan);
  delete actionPlan.items.properties.source;
  if (requirementIds.length) {
    actionPlan.items.properties.requirementId.enum = requirementIds;
    actionPlan.maxItems = 3;
  } else delete actionPlan.items.properties.requirementId;
  return object({ actionPlan });
}

export function judgeDisagreementsSchemaForStrategyIds(strategyIds, candidateStages) {
  validateDynamicIds(strategyIds, 'Judge disagreements schema');
  if (!Array.isArray(candidateStages) || candidateStages.length > 4 ||
      candidateStages.some((candidate) => !['strategist', 'analyst', 'revision', 'simulator'].includes(candidate.stage)) ||
      new Set(candidateStages.map((candidate) => candidate.stage)).size !== candidateStages.length) {
    throw new TypeError('Judge disagreements schema requires up to four unique earlier stages.');
  }
  const item = structuredClone(outputSchemas.judge.properties.agentDisagreements.items);
  item.properties.stage.enum = candidateStages.map((candidate) => candidate.stage);
  item.properties.preferredStrategyIds.items.enum = [...strategyIds];
  return {
    type: 'object',
    properties: { agentDisagreements: { type: 'array', minItems: candidateStages.length, maxItems: candidateStages.length, items: item } },
    required: ['agentDisagreements'], additionalProperties: false,
  };
}

/** A decision-scoped schema for resolving the complete supplied challenge set. */
export function revisionChallengeResolutionSchemaForIds(challengeIds) {
  validateDynamicIds(challengeIds, 'Revision challenge schema', 12);
  return {
    type: 'object',
    properties: {
      challengeResolutions: {
        type: 'array', minItems: challengeIds.length, maxItems: challengeIds.length,
        items: {
          type: 'object',
          properties: {
            ...challengeResolution.properties,
            challengeId: { type: 'string', enum: [...challengeIds] },
            disposition: { type: 'string', enum: ['accepted', 'rejected'] },
            rationale: { type: 'string', minLength: 16, maxLength: 1600 },
          },
          required: ['challengeId', 'disposition', 'rationale'],
          additionalProperties: false,
        },
      },
    },
    required: ['challengeResolutions'],
    additionalProperties: false,
  };
}
