const scoreInRange = (value) => Number.isFinite(value) && value >= 0 && value <= 100;
export const feasibilityText = {
  satisfied: 'Recorded hard checks satisfied', violated: 'Hard constraint violated',
  unknown: 'Hard constraint feasibility unknown', not_applicable: 'No hard constraints recorded',
};
const rankPrecision = 1e8;
const scoreKey = (value) => Math.round(value * rankPrecision);

export function rankScores(rows) {
  const sorted = [...rows].sort((a, b) =>
    (b.total === null ? -1 : scoreKey(b.total)) - (a.total === null ? -1 : scoreKey(a.total)) || a.id.localeCompare(b.id));
  let rank = 0;
  return sorted.map((row, index) => {
    if (row.total === null) return { ...row, rank: null };
    if (index === 0 || scoreKey(row.total) !== scoreKey(sorted[index - 1].total)) rank = index + 1;
    return { ...row, rank };
  });
}

function scopedCheck(strategy, requirement) {
  const realistic = strategy?.scenarios?.find(({ type }) => type === 'realistic');
  return (realistic?.checks ?? strategy?.checks)?.find(({ requirementId }) => requirementId === requirement.id);
}

export function hardConstraintStatus(assessment, strategy) {
  if (!assessment) return 'unknown';
  const requirements = (assessment.requirements ?? []).filter(({ kind }) => kind === 'hard');
  const unresolved = (assessment.unmeasured ?? []).some(({ kind }) => kind === 'hard');
  const statuses = requirements.map((requirement) => {
    if (requirement.scope === 'baseline') return assessment.baselineChecks?.find(({ requirementId }) => requirementId === requirement.id)?.status;
    const revised = strategy?.checks?.find(({ requirementId }) => requirementId === requirement.id)?.status;
    const scenario = scopedCheck(strategy, requirement)?.status;
    if (revised === 'violated' || scenario === 'violated') return 'violated';
    return revised === 'satisfied' && scenario === 'satisfied' ? 'satisfied' : 'unknown';
  });
  if (statuses.includes('violated') || strategy?.compliance === 'violated') return 'violated';
  if (unresolved || statuses.some((status) => status !== 'satisfied') || strategy?.compliance === 'unknown') return 'unknown';
  return statuses.length ? 'satisfied' : 'not_applicable';
}

export function matrixEvidence(record) {
  const report = record.report ?? {};
  const strategies = [report.revisedStrategies, record.stages?.revision?.output?.strategies,
    report.originalStrategies, record.stages?.strategist?.output?.strategies].find((items) => items?.length) ?? [];
  const evaluations = record.stages?.analyst?.output?.evaluations ?? report.comparativeScores ?? [];
  const assessment = record.assessment;
  const byId = new Map((assessment?.strategies ?? []).map((item) => [item.strategyId, item]));
  const criteria = [];
  if (evaluations.some(({ score, strategyId }) => scoreInRange(score) && strategies.some(({ id }) => id === strategyId))) {
    criteria.push({ id: 'analyst', label: 'Overall Analyst score', type: 'model', weight: 1,
      scores: Object.fromEntries(evaluations.filter(({ score }) => scoreInRange(score)).map(({ strategyId, score }) => [strategyId, score])) });
  }
  for (const requirement of assessment?.requirements ?? []) {
    if (requirement.kind !== 'objective' || requirement.scope === 'baseline') continue;
    const scores = strategies.flatMap(({ id }) => {
      const status = scopedCheck(byId.get(id), requirement)?.status;
      return status === 'satisfied' || status === 'violated' ? [[id, status === 'satisfied' ? 100 : 0]] : [];
    });
    criteria.push({ id: `objective:${requirement.id}`, label: requirement.label, type: 'objective', weight: scores.length ? 1 : 0, scores: Object.fromEntries(scores) });
  }
  return {
    recommendedId: report.recommendedStrategyId ?? null,
    strategies: strategies.map(({ id, title }) => ({ id, title, feasibility: hardConstraintStatus(assessment, byId.get(id)) })),
    criteria,
  };
}

export function normalizeWeights(criteria, overrides = {}) {
  const raw = criteria.map(({ id, weight }) => scoreInRange(overrides[id]) ? overrides[id] : weight);
  const total = raw.reduce((sum, value) => sum + value, 0);
  return total > 0 ? raw.map((value) => value / total) : null;
}

export function weightedMatrix(evidence, { weights = {}, scores = {}, criteria: custom = [] } = {}) {
  const criteria = [...evidence.criteria, ...custom.map(({ id, label }) => ({ id, label, weight: 1, scores: {}, type: 'user' }))];
  const normalized = normalizeWeights(criteria, weights);
  const rows = evidence.strategies.map((strategy) => {
    const cells = criteria.map((criterion, index) => {
      const input = scores[criterion.id]?.[strategy.id];
      const original = criterion.scores[strategy.id];
      const entered = criterion.type === 'user' && scoreInRange(input);
      const score = entered ? input : scoreInRange(original) ? original : null;
      const weight = normalized?.[index] ?? null;
      return { score, source: score === null ? null : entered ? 'user' : criterion.type, weight, contribution: score === null || weight === null ? null : score * weight };
    });
    const incomplete = cells.some(({ weight, score }) => weight > 0 && score === null);
    const total = !normalized || incomplete ? null : cells.reduce((sum, item) => sum + (item.contribution ?? 0), 0);
    return { ...strategy, cells, total };
  });
  return { criteria, normalized, rows: rankScores(rows) };
}
