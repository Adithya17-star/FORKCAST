import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDecisionInput, validateSettings, validateAgentOutput } from '../backend/validation.js';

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
