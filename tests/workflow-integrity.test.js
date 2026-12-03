import test from 'node:test';
import assert from 'node:assert/strict';
import { agentOutputIssues, judgeRecommendationIssues, judgeScheduleIssues, workflowOutputIssues } from '../backend/validation.js';

const strategies = [
  { id: 'option-a', title: 'Alpha', description: 'First path.', rationale: 'Fits goals.', tradeoffs: [] },
  { id: 'option-b', title: 'Beta', description: 'Second path.', rationale: 'Moves quickly.', tradeoffs: [] },
];
const analyst = { evaluations: [
  { strategyId: 'option-a', score: 80 }, { strategyId: 'option-b', score: 60 },
] };
const challenges = { challenges: [
  { challengeId: 'challenge-01', strategyId: 'option-a' },
  { challengeId: 'challenge-02', strategyId: 'option-b' },
] };
const revision = {
  objectives: ['Protect savings', 'Maintain optionality'],
  strategies, recommendedStrategyId: 'option-a',
  challengeResolutions: [
    { challengeId: 'challenge-01', disposition: 'accepted', rationale: 'Add a checkpoint and a cost limit.' },
    { challengeId: 'challenge-02', disposition: 'rejected', rationale: 'This risk is already bounded by the exit criteria.' },
  ],
};
const simulation = {
  viableStrategyIds: ['option-a', 'option-b'], excludedStrategies: [], strongestOption: 'option-a',
  scenarios: ['optimistic', 'realistic', 'pessimistic'].map((type) => ({
    type, strategyOutcomes: strategies.map(({ id }) => ({ strategyId: id })),
  })),
};
const strategist = { objectives: [...revision.objectives], strategies, recommendedStrategyId: 'option-a' };
const judge = {
  recommendedStrategyId: 'option-a', alternatives: [{ strategyId: 'option-b', whyNot: 'Less fit.' }],
  executiveSummary: 'Alpha offers the best fit.', recommendation: 'Choose Alpha.', reasons: [],
  analystScoreReview: {
    topScoringStrategyIds: ['option-a'], selectedStrategyId: 'option-a', selectedScore: 80,
    overrideReason: '', ranking: [
      { strategyId: 'option-a', score: 80, rank: 1 }, { strategyId: 'option-b', score: 60, rank: 2 },
    ],
  },
  agentDisagreements: [],
};
const previous = { strategist, analyst, devilsAdvocate: challenges, revision, simulator: simulation };

test('all stage handoffs pass when strategies, challenges, rankings and scenarios align', () => {
  assert.deepEqual(workflowOutputIssues('analyst', analyst, { strategist }), []);
  assert.deepEqual(workflowOutputIssues('devilsAdvocate', challenges, { strategist }), []);
  assert.deepEqual(workflowOutputIssues('revision', revision, { strategist, devilsAdvocate: challenges }), []);
  assert.deepEqual(workflowOutputIssues('simulator', simulation, { revision }), []);
  assert.deepEqual(workflowOutputIssues('judge', judge, previous), []);
});

test('revision rejects removed original strategies, unresolved challenges and weak rationales', () => {
  const issues = workflowOutputIssues('revision', {
    ...revision,
    strategies: [strategies[0]],
    challengeResolutions: [{ challengeId: 'challenge-01', disposition: 'accepted', rationale: 'OK' }],
  }, { strategist, devilsAdvocate: challenges });
  assert.ok(issues.some((issue) => /complete original strategy set/.test(issue)));
  assert.ok(issues.some((issue) => /did not address challenges/.test(issue)));
  assert.ok(issues.some((issue) => /meaningful reason/.test(issue)));
});

test('live revision integrity requires an exact copy of the original objectives array', () => {
  const sourceObjectives = ['Protect income', 'Test demand'];
  const revisedObjectives = ['Test demand', 'Protect income'];
  assert.ok(workflowOutputIssues('revision', { ...revision, objectives: revisedObjectives }, {
    strategist: { ...strategist, objectives: sourceObjectives }, devilsAdvocate: challenges,
  }).some((issue) => /copy the complete original objectives array without changes/.test(issue)));
  assert.deepEqual(workflowOutputIssues('revision', { ...revision, objectives: sourceObjectives }, {
    strategist: { ...strategist, objectives: sourceObjectives }, devilsAdvocate: challenges,
  }), []);
});

test('invalid strategy references and incomplete Analyst coverage return actionable errors', () => {
  const analystIssues = workflowOutputIssues('analyst', { evaluations: [{ strategyId: 'unknown', score: 1 }] }, { strategist });
  assert.ok(analystIssues.some((issue) => /omitted original strategies/.test(issue)));
  assert.ok(analystIssues.some((issue) => /unknown strategy IDs/.test(issue)));
  const challengeIssues = workflowOutputIssues('devilsAdvocate', { challenges: [{ challengeId: 'c1', strategyId: 'unknown' }] }, { strategist });
  assert.ok(challengeIssues.some((issue) => /unknown strategy IDs/.test(issue)));
});

test('Devil\'s Advocate must challenge every strategy with known IDs and unique challenge IDs', () => {
  assert.deepEqual(workflowOutputIssues('devilsAdvocate', challenges, { strategist }), []);

  const emptyChallenges = agentOutputIssues('devilsAdvocate', { challenges: [] });
  assert.ok(emptyChallenges.some((issue) => /output\.challenges must contain at least 1 items/.test(issue)));

  const missingCoverage = workflowOutputIssues('devilsAdvocate', {
    challenges: [{ challengeId: 'challenge-01', strategyId: 'option-a' }],
  }, { strategist });
  assert.ok(missingCoverage.some((issue) => /challenge every original strategy.*Missing: option-b/.test(issue)));

  const unknownStrategy = workflowOutputIssues('devilsAdvocate', {
    challenges: [
      { challengeId: 'challenge-01', strategyId: 'option-a' },
      { challengeId: 'challenge-02', strategyId: 'unknown' },
    ],
  }, { strategist });
  assert.ok(unknownStrategy.some((issue) => /unknown strategy IDs: unknown/.test(issue)));

  const duplicateChallengeId = workflowOutputIssues('devilsAdvocate', {
    challenges: [
      { challengeId: 'challenge-01', strategyId: 'option-a' },
      { challengeId: 'challenge-01', strategyId: 'option-b' },
    ],
  }, { strategist });
  assert.ok(duplicateChallengeId.some((issue) => /challenge IDs must be unique/.test(issue)));
});

test('simulator requires linked outcomes for every viable strategy in all three scenarios', () => {
  const incomplete = structuredClone(simulation);
  incomplete.scenarios[1].strategyOutcomes.pop();
  incomplete.excludedStrategies = [{ strategyId: 'option-b', reason: 'Not considered.' }];
  const issues = workflowOutputIssues('simulator', incomplete, { revision });
  assert.ok(issues.some((issue) => /realistic scenario must include one linked outcome/.test(issue)));
  assert.ok(issues.some((issue) => /meaningful reason/.test(issue)));
  const missingScenario = agentOutputIssues('simulator', { ...simulation, scenarios: simulation.scenarios.slice(0, 2) });
  assert.ok(missingScenario.some((issue) => /at least 3 items/.test(issue)));
});

test('simulator rejects generated placeholder text in scenario evidence', () => {
  const placeholders = [
    'sentence for Option_B',
    'assumption for Option_B',
    'consequence for Option_D',
    'earlyWarning for Option_D',
  ];

  for (const placeholder of placeholders) {
    const invalid = structuredClone(simulation);
    invalid.scenarios[1].strategyOutcomes[0].outcome = placeholder;

    const issues = workflowOutputIssues('simulator', invalid, { revision });
    assert.ok(
      issues.some((issue) => /unresolved placeholder text/.test(issue)),
      `Expected rejection for: ${placeholder}`,
    );
  }

  assert.deepEqual(
    workflowOutputIssues('simulator', simulation, { revision }),
    [],
  );
});

test('Judge ranking must match Analyst scores and false highest-score claims are rejected', () => {
  const overrideJudge = {
    ...judge,
    recommendedStrategyId: 'option-b',
    executiveSummary: 'Beta is the highest-scoring strategy and should be selected.',
    analystScoreReview: {
      topScoringStrategyIds: ['option-a'], selectedStrategyId: 'option-b', selectedScore: 60,
      overrideReason: 'The lower-cost path better fits the hard launch deadline.',
      ranking: [
        { strategyId: 'option-b', score: 60, rank: 1 }, { strategyId: 'option-a', score: 80, rank: 2 },
      ],
    },
    alternatives: [{ strategyId: 'option-a', whyNot: 'The other path is less robust.' }],
    agentDisagreements: [
      { stage: 'strategist', preferredStrategyIds: ['option-a'], resolution: 'The final path better handles the launch deadline.' },
      { stage: 'analyst', preferredStrategyIds: ['option-a'], resolution: 'The final path better handles the launch deadline.' },
      { stage: 'revision', preferredStrategyIds: ['option-a'], resolution: 'The final path better handles the launch deadline.' },
      { stage: 'simulator', preferredStrategyIds: ['option-a'], resolution: 'The final path better handles the launch deadline.' },
    ],
  };
  const issues = workflowOutputIssues('judge', overrideJudge, previous);
  assert.ok(issues.some((issue) => /deterministic descending order/.test(issue)));
  assert.ok(issues.some((issue) => /lower-scored strategy has the highest score/.test(issue)));
  const falseClaimAboutAnotherOption = workflowOutputIssues('judge', {
    ...judge, reasons: ['Beta is the highest-scoring strategy.'],
  }, previous);
  assert.ok(falseClaimAboutAnotherOption.some((issue) => /lower-scored strategy has the highest score/.test(issue)));
  const accurateCorrection = workflowOutputIssues('judge', {
    ...judge, reasons: ['Beta is not the highest-scoring strategy; Alpha leads the Analyst ranking.'],
  }, previous);
  assert.deepEqual(accurateCorrection, []);
  const accurateComparison = workflowOutputIssues('judge', {
    ...judge, reasons: ['Beta scores lower than Alpha, which has the highest score.'],
  }, previous);
  assert.deepEqual(accurateComparison, []);
});

test('Judge recommendation IDs must map to one Analyst evaluation and a unique revised strategy', () => {
  assert.deepEqual(judgeRecommendationIssues(judge, previous), []);

  const unknown = judgeRecommendationIssues({ ...judge, recommendedStrategyId: 'option-c' }, previous);
  assert.ok(unknown.some((issue) => /invalid strategy ID "option-c".*Allowed strategy IDs: option-a, option-b/.test(issue)));

  const missingEvaluation = judgeRecommendationIssues(judge, {
    ...previous,
    analyst: { evaluations: [analyst.evaluations[0]] },
  });
  assert.ok(missingEvaluation.some((issue) => /exactly one Analyst evaluation.*option-b/.test(issue)));

  const duplicateRevisedId = judgeRecommendationIssues(judge, {
    ...previous,
    revision: { strategies: [...strategies, strategies[0]] },
  });
  assert.ok(duplicateRevisedId.some((issue) => /Revised strategy IDs must be unique/.test(issue)));

  const duplicateEvaluationId = judgeRecommendationIssues(judge, {
    ...previous,
    analyst: { evaluations: [...analyst.evaluations, analyst.evaluations[0]] },
  });
  assert.ok(duplicateEvaluationId.some((issue) => /Analyst evaluations must use each strategy ID exactly once/.test(issue)));
});

test('Judge schedule validation accepts matching selected-strategy schedules across risk and action components', () => {
  const selected = {
    id: 'option-a', title: 'Balanced weekly plan',
    description: 'Reserve 4 hours/week for job applications and 2 hours/week for YouTube production.',
    rationale: 'Keep both efforts steady.', tradeoffs: [],
  };
  const judgeParts = {
    riskAnalysis: [{ risk: 'The workload may become uneven.', mitigation: 'Keep 4 hours/week for job applications and 2 hours/week for YouTube production.' }],
    actionPlan: [{ timeframe: 'This week', action: 'Use 4 hours/week for applications and 2 hours/week for YouTube.' }],
  };
  assert.deepEqual(judgeScheduleIssues(judgeParts, selected), []);
});

test('Judge schedule validation rejects conflicting weekly allocations and day/week mismatches', () => {
  const selected = {
    id: 'option-a', title: 'Balanced weekly plan',
    description: 'Reserve 4 hours/week for job applications and 2 hours/week for YouTube production.',
    rationale: 'Keep both efforts steady.', tradeoffs: [],
  };
  const weeklyConflict = judgeScheduleIssues({
    riskAnalysis: [{ risk: 'Workload imbalance.', mitigation: 'Keep 4 hours/week for job applications.' }],
    actionPlan: [{ timeframe: 'This week', action: 'Spend 3 hours/week on job applications.' }],
  }, selected);
  assert.ok(weeklyConflict.some((issue) => /actionPlan\[0\]\.action includes an unverified numeric schedule/.test(issue)));
  assert.ok(weeklyConflict.some((issue) => /conflicts with output\.riskAnalysis\[0\]\.mitigation/.test(issue)));

  const unitMismatch = judgeScheduleIssues({
    riskAnalysis: [{ risk: 'Workload imbalance.', mitigation: 'Keep 2 hours/day for YouTube production.' }],
    actionPlan: [],
  }, selected);
  assert.ok(unitMismatch.some((issue) => /unverified numeric schedule/.test(issue)));
});

test('Judge schedule validation rejects allocations absent from the selected strategy but ignores dates and scores', () => {
  const selected = {
    id: 'option-a', title: 'Measured plan', description: 'Review the plan at day 30 and again at day 90.',
    rationale: 'Use evidence to adjust.', tradeoffs: [],
  };
  assert.deepEqual(judgeScheduleIssues({
    riskAnalysis: [{ risk: 'Review the score at 82/100.', mitigation: 'Reassess at the 30-day checkpoint.' }],
    actionPlan: [{ timeframe: 'Next 30 days', action: 'Review results at days 30, 60, and 90; compare the score against 82/100.' }],
  }, selected), []);
  assert.ok(judgeScheduleIssues({
    riskAnalysis: [], actionPlan: [{ timeframe: 'This week', action: 'Allocate 3 hours/week to applications.' }],
  }, selected).some((issue) => /unverified numeric schedule/.test(issue)));
});

test('Judge schedule validation does not allow an alternative strategy allocation to stand in for selected evidence', () => {
  const selected = {
    id: 'option-a', title: 'Employment first', description: 'Reserve 4 hours/week for job applications.',
    rationale: 'Protect job search progress.', tradeoffs: [],
  };
  const alternative = { id: 'option-b', description: 'Reserve 2 hours/day for YouTube production.' };
  assert.match(alternative.description, /2 hours\/day/);
  assert.ok(judgeScheduleIssues({
    riskAnalysis: [], actionPlan: [{ timeframe: 'This week', action: 'Reserve 2 hours/day for YouTube production.' }],
  }, selected).some((issue) => /unverified numeric schedule/.test(issue)));
});
