import { rankScores } from './decision-matrix.js';

const epsilon = 1e-10;

export function rankingsAtWeight(lines, weight) {
  return rankScores(lines.map(({ id, base, slope }) => ({ id, total: base + slope * weight })));
}

export function sensitivityFor(matrix, criterionId) {
  const index = matrix.criteria.findIndex(({ id }) => id === criterionId);
  if (index < 0 || matrix.rows.length < 2 || !matrix.normalized) return { reason: 'At least two strategies and a positive weight are needed.' };
  const remainder = matrix.normalized.reduce((sum, value, at) => at === index ? sum : sum + value, 0);
  if (!remainder) return { reason: 'Give another criterion positive importance so the remaining weight can be distributed.' };
  if (matrix.rows.some(({ cells }) => cells.some(({ score, weight }, at) => (at === index || weight > 0) && score === null))) {
    return { reason: 'Every strategy needs scores for this criterion and the other positively weighted criteria.' };
  }
  const lines = matrix.rows.map(({ id, cells }) => {
    const base = cells.reduce((sum, cell, at) => at === index ? sum : sum + cell.contribution, 0) / remainder;
    return { id, base, slope: cells[index].score - base };
  });
  const thresholds = [];
  for (const [index, left] of lines.entries()) {
    for (const right of lines.slice(index + 1)) {
      const slope = left.slope - right.slope;
      if (Math.abs(slope) <= epsilon) continue;
      const crossing = (right.base - left.base) / slope;
      if (crossing < -epsilon || crossing > 1 + epsilon) continue;
      const weight = Math.min(1, Math.max(0, crossing));
      const existing = thresholds.find((item) => Math.abs(item.weight - weight) <= epsilon);
      const pair = [left.id, right.id];
      if (existing) existing.pairs.push(pair);
      else thresholds.push({ weight, pairs: [pair] });
    }
  }
  thresholds.sort((a, b) => a.weight - b.weight);
  const boundaries = [0, ...thresholds.map(({ weight }) => weight).filter((weight) => weight > 0 && weight < 1), 1];
  const intervals = boundaries.slice(1).map((end, index) => {
    const start = boundaries[index];
    return { start, end, ranks: rankingsAtWeight(lines, (start + end) / 2) };
  });
  return { lines, thresholds, intervals, initial: matrix.normalized[index] };
}
