const string = (maxLength = 1200, minLength = 1) => ({ type: 'string', minLength, maxLength });
const stringList = (maxItems = 12) => ({ type: 'array', maxItems, items: string(1000) });
const object = (properties, optional = []) => ({
  type: 'object', properties,
  required: Object.keys(properties).filter((key) => !optional.includes(key)),
  additionalProperties: false,
});
const array = (items, minItems = 0, maxItems = 12) => ({ type: 'array', minItems, maxItems, items });
const strategyId = string(50);
const numberScore = { type: 'number', minimum: 0, maximum: 100 };
const strategy = {
  ...object({
    id: { ...strategyId, pattern: '^[a-zA-Z0-9_-]+$' },
    title: string(160), description: string(1200), rationale: string(1200), tradeoffs: stringList(),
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
}, ['challengeId']);
const challengeResolution = object({
  challengeId: string(50), disposition: { type: 'string', enum: ['accepted', 'rejected'] }, rationale: string(1600),
});
const strategyOutcome = object({
  strategyId, outcome: string(1800), assumptions: stringList(), consequences: stringList(), earlyWarnings: stringList(),
});
const scenario = object({
  type: { type: 'string', enum: ['optimistic', 'realistic', 'pessimistic'] }, outcome: string(1800),
  assumptions: stringList(), consequences: stringList(), earlyWarnings: stringList(),
  strategyOutcomes: array(strategyOutcome, 0, 6),
});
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
const agentDisagreement = object({
  stage: { type: 'string', enum: ['strategist', 'analyst', 'revision', 'simulator'] },
  preferredStrategyIds: stringList(6), resolution: string(1600),
});
const strategyTracking = object({
  originalStrategyIds: stringList(6), revisedStrategyIds: stringList(6),
  lineage: array(object({ originalId: strategyId, revisedId: strategyId }), 2, 6),
});

const simulatorSchema = object({
  scenarios: array(scenario, 3, 3),
  strongestOption: strategyId, fragilityFactors: stringList(),
  viableStrategyIds: stringList(6), excludedStrategies: array(excludedStrategy, 0, 6),
});

const judgeProperties = {
  executiveSummary: string(2500), recommendedStrategyId: strategyId, recommendation: string(3000),
  confidence: object({ level: { type: 'string', enum: ['low', 'medium', 'high'] }, score: numberScore, rationale: string() }),
  reasons: stringList(), alternatives: array(object({ strategyId, whyNot: string() }), 0, 6),
  riskAnalysis: array(object({ risk: string(), severity: { type: 'string', enum: ['low', 'medium', 'high', 'unspecified'] }, mitigation: string() }), 0, 12),
  assumptions: stringList(), uncertainties: stringList(), actionPlan: array(object({ timeframe: string(80), action: string(1000) }), 1, 12),
  analystScoreReview: judgeScoreReview,
  agentDisagreements: array(agentDisagreement, 0, 4),
};
const reportProperties = {
  ...judgeProperties,
  analystScoreReview: scoreReview,
  originalStrategies: strategies(), revisedStrategies: strategies(), comparativeScores: array(comparativeScore, 2, 6),
  strategyTracking,
  challengeResolutions: array(object({
    challengeId: string(50), strategyId, disposition: { type: 'string', enum: ['accepted', 'rejected'] },
    rationale: string(1600), challenge: string(), failureCondition: string(), mitigation: string(),
  }), 1, 12),
  scenarioAnalysis: simulatorSchema,
};
const reportOnlyFields = ['originalStrategies', 'revisedStrategies', 'comparativeScores', 'strategyTracking', 'challengeResolutions', 'scenarioAnalysis'];

export const outputSchemas = {
  strategist: object(commonStrategy()),
  analyst: object({
    evaluations: array(object({
      strategyId, strengths: stringList(), opportunities: stringList(), risks: stringList(),
      assumptions: stringList(), unknowns: stringList(), score: numberScore,
    }), 2, 6),
    keyUnknowns: stringList(), comparisons: stringList(),
  }),
  devilsAdvocate: object({
    challenges: array(challenge, 1, 12),
    blindSpots: stringList(), alternativeInterpretation: string(2000), assumptionsToTest: stringList(),
  }),
  revision: object({
    ...commonStrategy(), responseToCriticism: string(2000),
    challengeResolutions: array(challengeResolution, 0, 12),
  }, ['challengeResolutions']),
  simulator: simulatorSchema,
  judge: object(judgeProperties, ['analystScoreReview', 'agentDisagreements']),
  report: object(reportProperties, ['analystScoreReview', 'agentDisagreements', ...reportOnlyFields]),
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
