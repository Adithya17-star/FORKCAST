import test from 'node:test';
import assert from 'node:assert/strict';
import { agentOutputIssues, validateAgentOutput } from '../backend/validation.js';
import { confidencePercent } from '../src/api.js';

const strategies = ['a', 'b'].map((id) => ({ id, title: `Option ${id}`, description: `Description for ${id}.`, rationale: `Rationale for ${id}.`, tradeoffs: [] }));
const strategyOutput = (confidence) => ({
  objectives: ['Reduce uncertainty'], strategies, recommendedStrategyId: 'a', confidence,
  knownFacts: ['The deadline is known'], assumptions: ['Resources remain available'],
});
const judgeOutput = (score) => ({
  executiveSummary: 'Choose a measured path.', recommendedStrategyId: 'a', recommendation: 'Test the first option against the known deadline.',
  confidence: { level: 'medium', score, rationale: 'The deadline is clear, while capacity remains uncertain.' },
  reasons: ['The option limits exposure.'], alternatives: [{ strategyId: 'b', whyNot: 'It commits more resources before validation.' }],
  riskAnalysis: [], assumptions: ['Resources remain available.'], uncertainties: ['Actual workload.'],
  actionPlan: [{ timeframe: 'This week', action: 'Confirm the available capacity.' }],
});
const reportOutput = (score) => ({
  ...judgeOutput(score),
  originalStrategies: strategies, revisedStrategies: strategies,
  comparativeScores: [{ strategyId: 'a', score: 80, rank: 1 }, { strategyId: 'b', score: 70, rank: 2 }],
  strategyTracking: { originalStrategyIds: ['a', 'b'], revisedStrategyIds: ['a', 'b'], lineage: [{ originalId: 'a', revisedId: 'a' }, { originalId: 'b', revisedId: 'b' }] },
  challengeResolutions: [{ challengeId: 'c1', strategyId: 'a', disposition: 'accepted', rationale: 'Add a capacity check before committing.', challenge: 'Capacity may be too limited.', failureCondition: 'The first milestone cannot be met.', mitigation: 'Run an initial workload check.' }],
  scenarioAnalysis: {
    scenarios: ['optimistic', 'realistic', 'pessimistic'].map((type) => ({ type, outcome: `${type} case.`, assumptions: [], consequences: [], earlyWarnings: [], strategyOutcomes: [] })),
    strongestOption: 'a', fragilityFactors: [], viableStrategyIds: ['a', 'b'], excludedStrategies: [],
  },
});

test('all model confidence fields accept boundary and representative values on a strict 0–1 scale', () => {
  for (const value of [0, 0.5, 0.85, 1]) {
    assert.equal(validateAgentOutput('strategist', strategyOutput(value)), true, `strategist confidence ${value}`);
    assert.equal(validateAgentOutput('revision', { ...strategyOutput(value), responseToCriticism: 'Added a measurable capacity checkpoint.', challengeResolutions: [] }), true, `revision confidence ${value}`);
    assert.equal(validateAgentOutput('judge', judgeOutput(value)), true, `judge confidence ${value}`);
    assert.equal(validateAgentOutput('report', reportOutput(value)), true, `report confidence ${value}`);
  }
});

test('model confidence rejects negative, above-one, and percentage-style values without normalization', () => {
  for (const value of [-0.01, 1.01, 85]) {
    assert.ok(agentOutputIssues('strategist', strategyOutput(value)).some((issue) => /confidence must be (?:at least 0|at most 1)/.test(issue)), `strategist ${value}`);
    assert.ok(agentOutputIssues('revision', { ...strategyOutput(value), responseToCriticism: 'Added a measurable capacity checkpoint.', challengeResolutions: [] }).length, `revision ${value}`);
    assert.ok(agentOutputIssues('judge', judgeOutput(value)).some((issue) => /confidence\.score must be (?:at least 0|at most 1)/.test(issue)), `judge ${value}`);
    assert.ok(agentOutputIssues('report', reportOutput(value)).some((issue) => /confidence\.score must be (?:at least 0|at most 1)/.test(issue)), `report ${value}`);
  }
});

test('version-two persisted Judge percentages remain readable while new Judge outputs require ratios', () => {
  assert.equal(validateAgentOutput('judge', judgeOutput(74)), false);
  assert.equal(validateAgentOutput('judge', judgeOutput(74), { allowLegacyConfidencePercent: true, allowPlaceholders: true }), true);
  assert.equal(validateAgentOutput('report', reportOutput(74), { allowLegacyConfidencePercent: true, allowPlaceholders: true }), true);
  assert.equal(confidencePercent({ integrityVersion: 2 }, 74), 74);
  assert.equal(confidencePercent({ integrityVersion: 3 }, 0.85), 85);
});
