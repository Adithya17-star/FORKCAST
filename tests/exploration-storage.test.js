import test from 'node:test';
import assert from 'node:assert/strict';
import { explorationRunKey, freshExploration, loadExploration, saveExploration } from '../src/exploration-storage.js';
import { reportMarkdown } from '../src/api.js';

function memoryStorage() {
  const values = new Map();
  return { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key), values };
}

test('exploratory priorities and assumptions persist per completed run and reset independently', () => {
  const storage = memoryStorage();
  const record = { id: 'decision', integrityVersion: 7, completedAt: '2026-11-01T09:00:00.000Z',
    question: 'Which deployment path should we take?', report: { executiveSummary: 'Use a pilot.', recommendedStrategyId: 'pilot',
      confidence: { score: .7, level: 'medium' }, alternatives: [], riskAnalysis: [] } };
  const original = reportMarkdown(record);
  const key = explorationRunKey(record);
  const rerun = explorationRunKey({ ...record, completedAt: '2026-11-02T09:00:00.000Z' });
  const criterion = 'user:58af4861-0141-4dd1-9497-b7e5c3d084a3';
  const edits = freshExploration();
  edits.priorities.criteria.push({ id: criterion, label: 'My confidence in the rollout' });
  edits.priorities.weights[criterion] = 80;
  edits.priorities.scores[criterion] = { pilot: 75 };
  edits.assumptions.scope = { horizon: 4, cash: { 'cash_receipts:4': 0 }, targets: {}, measurements: {} };
  assert.equal(saveExploration(storage, key, edits), true);
  assert.deepEqual(loadExploration(storage, key), edits);
  assert.deepEqual(loadExploration(storage, rerun), freshExploration());
  assert.equal(reportMarkdown(record), original);
  assert.equal(saveExploration(storage, key, freshExploration()), true);
  assert.deepEqual(loadExploration(storage, key), freshExploration());
  assert.equal(storage.values.size, 0);
});

test('storage is bounded and malformed, future or blocked storage cannot break old reports', () => {
  const storage = memoryStorage();
  const state = freshExploration();
  state.priorities.weights = { analyst: 98, ignored: 200 };
  for (let index = 0; index < 19; index += 1) assert.equal(saveExploration(storage, `run-${index}`, state), true);
  const [[storageKey, payload]] = storage.values;
  assert.equal(JSON.parse(payload).runs.length, 12);
  assert.deepEqual(loadExploration(storage, 'run-0'), freshExploration());
  assert.deepEqual(loadExploration(storage, 'run-18').priorities.weights, { analyst: 98 });
  storage.setItem(storageKey, '{"version":2,"runs":[]}');
  assert.deepEqual(loadExploration(storage, 'run-18'), freshExploration());
  storage.setItem(storageKey, '{incomplete');
  assert.deepEqual(loadExploration(storage, 'run-18'), freshExploration());
  assert.equal(saveExploration(null, 'run-18', state), false);
});
