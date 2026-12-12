import test from 'node:test';
import assert from 'node:assert/strict';
import { weightedMatrix } from '../src/decision-matrix.js';
import { rankingsAtWeight, sensitivityFor } from '../src/decision-sensitivity.js';

const evidence = {
  strategies: ['a', 'b', 'c'].map((id) => ({ id })),
  criteria: [
    { id: 'speed', weight: 1, type: 'model', scores: { a: 100, b: 50, c: 10 } },
    { id: 'fit', weight: 1, type: 'model', scores: { a: 0, b: 50, c: 80 } },
  ],
};

test('one-at-a-time weight variation finds exact rank transitions and break-even ties', () => {
  const current = sensitivityFor(weightedMatrix(evidence), 'speed');
  assert.deepEqual(current.thresholds.map(({ weight }) => weight), [3/7, 8/17, .5]);
  assert.deepEqual(current.intervals.map(({ ranks }) => ranks.map(({ id }) => id).join('')), ['cba', 'bca', 'bac', 'abc']);
  assert.deepEqual(rankingsAtWeight(current.lines, .5).map(({ rank }) => rank), [1, 1, 3]);
  assert.equal(current.initial, .5);
});

test('missing scores and no redistributable weight produce explanations, and permanent ties create no spurious transitions', () => {
  const one = { ...evidence, criteria: evidence.criteria.slice(0, 1) };
  assert.match(sensitivityFor(weightedMatrix(one), 'speed').reason, /another criterion/);
  const missing = structuredClone(evidence);
  delete missing.criteria[0].scores.a;
  assert.match(sensitivityFor(weightedMatrix(missing), 'speed').reason, /Every strategy/);
  const tied = structuredClone(evidence);
  tied.criteria.forEach((item) => { item.scores = { a: 50, b: 50, c: 50 }; });
  const outcome = sensitivityFor(weightedMatrix(tied), 'speed');
  assert.equal(outcome.thresholds.length, 0);
  assert.ok(outcome.intervals[0].ranks.every(({ rank }) => rank === 1));
});
