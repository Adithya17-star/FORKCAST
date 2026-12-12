import test from 'node:test';
import assert from 'node:assert/strict';
import { matrixEvidence, normalizeWeights, weightedMatrix } from '../src/decision-matrix.js';

const strategies = [{ id: 'a', title: 'Pilot' }, { id: 'b', title: 'Launch' }];
const newer = {
  status: 'completed',
  report: { recommendedStrategyId: 'b', revisedStrategies: strategies, comparativeScores: [{ strategyId: 'a', score: 90 }, { strategyId: 'b', score: 70 }] },
  assessment: {
    requirements: [{ id: 'reserve', kind: 'hard' }, { id: 'speed', label: 'Speed objective', kind: 'objective' }],
    strategies: [
      { strategyId: 'a', checks: [{ requirementId: 'reserve', status: 'violated' }, { requirementId: 'speed', status: 'satisfied' }] },
      { strategyId: 'b', checks: [{ requirementId: 'reserve', status: 'satisfied' }, { requirementId: 'speed', status: 'violated' }],
        scenarios: [{ type: 'realistic', checks: [{ requirementId: 'reserve', status: 'unknown' }, { requirementId: 'speed', status: 'violated' }] }] },
    ],
  },
};

test('weighted scores normalize, show exact contributions and retain recorded feasibility and ranking', () => {
  const original = JSON.stringify(newer);
  const evidence = matrixEvidence(newer);
  assert.deepEqual(normalizeWeights(evidence.criteria, { analyst: 3 }), [0.75, 0.25]);
  const result = weightedMatrix(evidence, { weights: { analyst: 3 } });
  assert.deepEqual(result.rows.map(({ id, total, rank, feasibility }) => [id, total, rank, feasibility]),
    [['a', 92.5, 1, 'violated'], ['b', 52.5, 2, 'unknown']]);
  assert.deepEqual(result.rows[0].cells.map(({ contribution, source }) => [contribution, source]), [[67.5, 'model'], [25, 'objective']]);
  assert.equal(evidence.recommendedId, 'b');
  assert.equal(JSON.stringify(newer), original);
});

test('missing scores stay unavailable, zero weights opt out and exact ties share a rank', () => {
  const evidence = matrixEvidence(newer);
  const criteria = [{ id: 'personal', label: 'Learning' }];
  const incomplete = weightedMatrix(evidence, { criteria, scores: { personal: { a: 4 } } });
  assert.equal(incomplete.rows[1].rank, null);
  assert.equal(incomplete.rows[1].cells[2].score, null);
  assert.equal(incomplete.rows[0].cells[2].source, 'user');
  const tied = weightedMatrix(evidence, { criteria, scores: { personal: { a: 0, b: 0 } },
    weights: { analyst: 0, 'objective:speed': 0 } });
  assert.deepEqual(tied.rows.map(({ total, rank }) => [total, rank]), [[0, 1], [0, 1]]);
  const zero = weightedMatrix(evidence, { weights: { analyst: 0, 'objective:speed': 0 } });
  assert.equal(zero.normalized, null);
  assert.ok(zero.rows.every(({ total, rank }) => total === null && rank === null));
});

test('historical decisions provide only the evidence they recorded', () => {
  const record = { report: { originalStrategies: strategies, comparativeScores: [{ strategyId: 'a', score: 72 }] } };
  const matrix = weightedMatrix(matrixEvidence(record));
  assert.deepEqual(matrix.rows.map(({ total, feasibility }) => [total, feasibility]), [[72, 'unknown'], [null, 'unknown']]);
  assert.deepEqual(matrixEvidence({}).criteria, []);
});
