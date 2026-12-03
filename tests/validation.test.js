import test from 'node:test';
import assert from 'node:assert/strict';
import { agentOutputIssues, validateDecisionInput, validateSettings, validateAgentOutput } from '../backend/validation.js';

const reportStrategies = ['a', 'b'].map((id) => ({
  id, title: `Option ${id}`, description: `A complete plan for option ${id}.`, rationale: `This plan fits the stated objective for ${id}.`, tradeoffs: [],
}));
const validJudgeNarrative = (overrides = {}) => ({
  executiveSummary: 'Option A preserves flexibility while meeting the deadline.',
  recommendedStrategyId: 'a',
  recommendation: 'Choose option A and review progress at the next checkpoint.',
  confidence: { level: 'medium', score: 0.7, rationale: 'The timeline is known, but capacity remains uncertain.' },
  reasons: ['It supports the stated objective.'],
  alternatives: [{ strategyId: 'b', whyNot: 'Option B commits more resources before validation.' }],
  riskAnalysis: [], assumptions: ['The available capacity remains stable.'], uncertainties: ['The final workload is not yet known.'],
  actionPlan: [{ timeframe: 'This week', action: 'Confirm the available capacity before committing.' }],
  ...overrides,
});
const validReport = (overrides = {}) => ({
  ...validJudgeNarrative(overrides),
  originalStrategies: reportStrategies, revisedStrategies: reportStrategies,
  comparativeScores: [{ strategyId: 'a', score: 80, rank: 1 }, { strategyId: 'b', score: 70, rank: 2 }],
  strategyTracking: {
    originalStrategyIds: ['a', 'b'], revisedStrategyIds: ['a', 'b'],
    lineage: [{ originalId: 'a', revisedId: 'a' }, { originalId: 'b', revisedId: 'b' }],
  },
  challengeResolutions: [{
    challengeId: 'challenge-a', strategyId: 'a', disposition: 'accepted', rationale: 'Add a checkpoint before committing resources.',
    challenge: 'Capacity may be constrained.', failureCondition: 'The first milestone cannot be met.', mitigation: 'Test capacity before the first milestone.',
  }],
  scenarioAnalysis: {
    scenarios: ['optimistic', 'realistic', 'pessimistic'].map((type) => ({
      type, outcome: `${type} outcome for option A.`, assumptions: [], consequences: [], earlyWarnings: [],
      strategyOutcomes: [{ strategyId: 'a', outcome: `${type} path for option A.`, assumptions: [], consequences: [], earlyWarnings: [] }],
    })),
    strongestOption: 'a', fragilityFactors: [], viableStrategyIds: ['a'], excludedStrategies: [{ strategyId: 'b', reason: 'Option B exceeds the current capacity constraint.' }],
  },
});

test('decision input validation accepts the documented request shape', () => {
  assert.deepEqual(validateDecisionInput({ title: 'Career choice', question: 'Should I change jobs?', context: '', constraints: ['Six months'], alternatives: ['Stay'] }), { ok: true, errors: [] });
});

test('decision input validation rejects missing fields and oversized lists', () => {
  const result = validateDecisionInput({ title: '', question: 'x'.repeat(5001), constraints: Array(13).fill('x') });
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 3);
});

test('decision input validation accepts up to six alternatives and rejects more', () => {
  const base = { title: 'Career choice', question: 'Should I change jobs?' };
  assert.equal(validateDecisionInput({ ...base, alternatives: Array(6).fill('Option') }).ok, true);
  const result = validateDecisionInput({ ...base, alternatives: Array(7).fill('Option') });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => /alternatives must be a list of up to 6 items/.test(error)));
});

test('settings allow only valid local HTTP endpoints, model names, and reasoning styles', () => {
  assert.equal(validateSettings({ ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:3b', style: 'balanced' }).ok, true);
  assert.equal(validateSettings({ ollamaBaseUrl: 'file:///private', model: '' }).ok, false);
  assert.equal(validateSettings({ ollamaBaseUrl: 'http://user:pass@localhost:11434' }).ok, false);
  assert.equal(validateSettings({ style: 'improvised' }).ok, false);
  assert.equal(validateSettings({ timeoutMs: 300_000 }).ok, true);
  assert.equal(validateSettings({ timeoutMs: 9_999 }).ok, false);
  assert.equal(validateSettings({ timeoutMs: 600_001 }).ok, false);
});

test('structured agent output validation rejects malformed schemas and valid strategist output passes', () => {
  const output = {
    objectives: ['Preserve flexibility'],
    strategies: [
      { id: 'a', title: 'Option A', description: 'A course.', rationale: 'Fits timing.', tradeoffs: ['Delay'] },
      { id: 'b', title: 'Option B', description: 'Another course.', rationale: 'More direct.', tradeoffs: ['Risk'] },
    ],
    recommendedStrategyId: 'a', confidence: 0.65, knownFacts: ['A date was supplied'], assumptions: ['Budget remains available'],
  };
  assert.equal(validateAgentOutput('strategist', output), true);
  assert.equal(validateAgentOutput('strategist', { ...output, recommendedStrategyId: 'missing' }), false);
  assert.equal(validateAgentOutput('analyst', { evaluations: [] }), false);
});

test('structured agent output validation rejects unresolved model placeholders', () => {
  const output = {
    objectives: ['Reduce cost while meeting launch requirements'],
    strategies: [
      { id: 'a', title: 'Local models', description: 'Run models on managed local infrastructure.', rationale: 'Avoid recurring per-request fees.', tradeoffs: ['Requires capacity planning'] },
      { id: 'b', title: 'Cloud APIs', description: 'Use a hosted model API for inference.', rationale: 'Reduce infrastructure work.', tradeoffs: ['Recurring usage fees'] },
    ],
    recommendedStrategyId: 'a', confidence: 0.6, knownFacts: ['The launch window is six months'], assumptions: ['...'],
  };
  assert.equal(validateAgentOutput('strategist', output), false);
  assert.equal(validateAgentOutput('strategist', { ...output, assumptions: ['The team can operate the deployment reliably.'] }), true);
});

test('Strategist accepts complete, punctuated, and near-limit titles but rejects the observed mid-word ending', () => {
  const base = {
    objectives: ['Preserve flexibility'],
    strategies: [
      { id: 'a', title: 'A complete strategy title', description: 'Full description A.', rationale: 'Fits the goal.', tradeoffs: [] },
      { id: 'b', title: 'Career First: apply steadily and keep a weekly channel schedule.', description: 'Full description B.', rationale: 'Protects employment progress.', tradeoffs: [] },
    ],
    recommendedStrategyId: 'a', confidence: 0.7, knownFacts: ['The deadline is known'], assumptions: ['Capacity remains available'],
  };
  assert.deepEqual(agentOutputIssues('strategist', base), []);

  const punctuation = structuredClone(base);
  punctuation.strategies[0].title = 'A complete plan: apply, review, and adjust!';
  assert.deepEqual(agentOutputIssues('strategist', punctuation), []);

  const numberEnding = structuredClone(base);
  numberEnding.strategies[0].title = 'Choose option 2';
  assert.deepEqual(agentOutputIssues('strategist', numberEnding), []);

  const shortWordEnding = structuredClone(base);
  shortWordEnding.strategies[0].title = 'Choose to go';
  assert.deepEqual(agentOutputIssues('strategist', shortWordEnding), []);

  const nearMaximum = structuredClone(base);
  nearMaximum.strategies[0].title = `${'A measured plan with clear goals and checkpoints. '.repeat(3)}Final plan`;
  assert.ok(nearMaximum.strategies[0].title.length > 150 && nearMaximum.strategies[0].title.length <= 160);
  assert.deepEqual(agentOutputIssues('strategist', nearMaximum), []);

  const incomplete = structuredClone(base);
  incomplete.strategies[1].title = 'YouTube Intensive: invest in storytelling and production whilecontin';
  assert.ok(agentOutputIssues('strategist', incomplete).some((issue) => /output\.strategies\[1\]\.title must end in a complete word/.test(issue)));
});

test('Judge rejects schema-example type names in executiveSummary and recommendation', () => {
  for (const field of ['executiveSummary', 'recommendation']) {
    const issues = agentOutputIssues('judge', validJudgeNarrative({ [field]: 'string' }));
    assert.ok(issues.some((issue) => issue === `output.${field} is unresolved placeholder text; provide decision-specific content.`), field);
    assert.equal(validateAgentOutput('judge', validJudgeNarrative({ [field]: 'string' })), false, field);
  }
});

test('Judge narrative still rejects existing placeholders and accepts natural-language text', () => {
  for (const placeholder of ['TODO', 'TBD', 'placeholder', 'sample text', '...', 'string']) {
    for (const field of ['executiveSummary', 'recommendation']) {
      assert.equal(validateAgentOutput('judge', validJudgeNarrative({ [field]: placeholder })), false, `${field}: ${placeholder}`);
    }
  }
  assert.equal(validateAgentOutput('judge', validJudgeNarrative()), true);
});

test('final report validation rejects placeholder Judge summary and recommendation', () => {
  for (const field of ['executiveSummary', 'recommendation']) {
    const report = validReport({ [field]: 'string' });
    assert.ok(agentOutputIssues('report', report).some((issue) => issue.startsWith(`output.${field} `)), field);
    assert.equal(validateAgentOutput('report', report), false, field);
  }
  assert.equal(validateAgentOutput('report', validReport()), true);
});
