import test from 'node:test';
import assert from 'node:assert/strict';
import { analysisViewData, confidencePercent, executionStageLabel, executionStageStatus, formatDate, reportMarkdown } from '../src/api.js';

test('execution log labels use stage status before timestamps', () => {
  const startedAt = '2026-12-09T16:36:31.864Z';
  const completedAt = '2026-12-09T16:55:12.583Z';
  assert.equal(executionStageLabel({ status: 'failed', startedAt }, 'failed'), 'Failed');
  assert.equal(executionStageLabel({ status: 'cancelled', startedAt }, 'cancelled'), 'Cancelled');
  assert.equal(executionStageLabel({ status: 'thinking', startedAt }, 'running'), 'Currently running');
  assert.equal(executionStageLabel({ status: 'thinking', startedAt }, 'interrupted'), 'Interrupted');
  assert.equal(executionStageStatus({ status: 'thinking', startedAt }, 'failed'), 'failed');
  assert.equal(executionStageLabel({ status: 'completed', completedAt }, 'failed'), formatDate(completedAt));
  assert.equal(executionStageLabel({ status: 'completed' }), 'Completed');
  assert.equal(executionStageLabel({ status: 'waiting', startedAt }), 'Awaiting previous stage');
  assert.equal(executionStageLabel(undefined), 'Awaiting previous stage');
});

const original = [{ id: 'local', title: 'Local AI', description: 'Run open models locally.' }];
const revised = [{ id: 'local', title: 'Local AI with fallback', description: 'Keep local inference with a fallback plan.' }];
const scores = [{ strategyId: 'local', score: 82, rank: 1 }];
const challenges = [{ challengeId: 'challenge-01', strategyId: 'local', disposition: 'accepted', challenge: 'Capacity risk', rationale: 'Add an initial load test.' }];
const disagreements = [{ stage: 'simulator', preferredStrategyIds: ['local'], resolution: 'The Judge chose the alternative for resilience.' }];
const simulation = {
  viableStrategyIds: ['local'], excludedStrategies: [], strongestOption: 'local',
  scenarios: ['optimistic', 'realistic', 'pessimistic'].map((type) => ({
    type, outcome: `${type} aggregate`, assumptions: [], consequences: [], earlyWarnings: [],
    strategyOutcomes: [{ strategyId: 'local', outcome: `${type} local outcome`, assumptions: ['Capacity holds'], consequences: ['Costs remain low'], earlyWarnings: ['Latency rises'] }],
  })),
};
const record = {
  id: 'decision-1', title: 'Startup AI strategy', question: 'Which path should we choose?',
  context: 'Six-month launch window.', objectives: 'Reduce cost and remain reliable.', constraints: ['Launch within six months'], alternatives: ['Local', 'Cloud'],
  stages: { strategist: { output: { knownFacts: ['The startup has a six-month window'] } } },
  report: {
    executiveSummary: 'Start locally and measure capacity.', recommendedStrategyId: 'local', recommendation: 'Use a measured local-first path.',
    confidence: { level: 'medium', score: 74, rationale: 'Capacity still needs testing.' }, reasons: ['Avoid recurring API cost.'],
    alternatives: [], riskAnalysis: [{ risk: 'Latency under load', severity: 'medium', mitigation: 'Load test before launch.' }],
    assumptions: ['Initial usage remains modest.'], uncertainties: ['Peak concurrent users.'], actionPlan: [{ timeframe: 'Month one', action: 'Run a representative load test.' }],
    originalStrategies: original, revisedStrategies: revised, comparativeScores: scores,
    strategyTracking: { originalStrategyIds: ['local'], revisedStrategyIds: ['local'], lineage: [{ originalId: 'local', revisedId: 'local' }] },
    analystScoreReview: { topScoringStrategyIds: ['local'], selectedStrategyId: 'local', selectedScore: 82, overrideReason: '', ranking: scores },
    challengeResolutions: challenges, agentDisagreements: disagreements, scenarioAnalysis: simulation,
  },
};

test('report and fork-map analysis use the same validated strategy, score, challenge and scenario data', () => {
  const analysis = analysisViewData(record);
  assert.strictEqual(analysis.originalStrategies, record.report.originalStrategies);
  assert.strictEqual(analysis.revisedStrategies, record.report.revisedStrategies);
  assert.strictEqual(analysis.comparativeScores, record.report.comparativeScores);
  assert.strictEqual(analysis.challengeResolutions, record.report.challengeResolutions);
  assert.strictEqual(analysis.agentDisagreements, record.report.agentDisagreements);
  assert.strictEqual(analysis.simulation, record.report.scenarioAnalysis);

  const markdown = reportMarkdown(record);
  for (const text of [
    '## Original strategies', 'Local AI', '## Revised strategies', 'Local AI with fallback',
    '82/100', 'challenge-01', 'The Judge chose the alternative for resilience.',
    'optimistic local outcome', 'realistic local outcome', 'pessimistic local outcome',
    'Latency under load', 'Run a representative load test.',
  ]) assert.ok(markdown.includes(text), `report should include ${text}`);
});

test('Markdown confidence displays versioned ratios as percentages and leaves historical percentages intact', () => {
  assert.equal(confidencePercent({ integrityVersion: 3 }, 0.85), 85);
  assert.equal(confidencePercent({ integrityVersion: 2 }, 74), 74);
  const current = { ...record, integrityVersion: 3, report: { ...record.report, confidence: { ...record.report.confidence, score: 0.85 } } };
  assert.match(reportMarkdown(current), /Confidence: medium \(85\/100\)/);
});

test('Markdown exports available research and safe source links from saved evidence', () => {
  const report = { ...record.report, research: { status: 'available', note: 'One public page was retrieved.', sources: [
    { title: 'Research brief', url: 'https://research.example/brief', contentStatus: 'retrieved', snippet: 'A bounded excerpt.' },
    { title: 'Historical URL', url: 'javascript:alert(1)', contentStatus: 'snippet_only' },
  ] } };
  const markdown = reportMarkdown({ ...record, report });
  assert.match(markdown, /External research was used/);
  assert.match(markdown, /Research brief.*https:\/\/research\.example\/brief.*page retrieved/);
  assert.doesNotMatch(markdown, /javascript:/i);
});

test('recommendation and Markdown use Judge reasons and isolate conflicting strategy history', () => {
  const saved = structuredClone(record);
  const claim = 'This path guarantees the minimum reserve.';
  saved.report.revisedStrategies[0].rationale = claim;
  saved.report.requirementTargets = [{ requirementId: 'reserve', label: 'Cash reserve', kind: 'hard',
    target: 500, unit: 'USD', operator: '>=', month: 3, status: 'unknown', basis: 'realistic' }];
  saved.report.confidence = { level: 'unavailable', rationale: 'Evidence is incomplete.' };
  saved.report.recommendation = 'Proceed only after checking the remaining risks.';
  const before = structuredClone(saved);
  const { recommendation } = analysisViewData(saved);
  const md = reportMarkdown(saved);
  assert.deepEqual(recommendation.reasons, saved.report.reasons);
  assert.match(recommendation.checks, /1 unknown/);
  assert.ok(md.includes(recommendation.text) && md.includes(recommendation.checks));
  assert.ok(md.includes('Why this fits') && md.includes('withheld'));
  const [summary, history] = md.split('## Revised strategies · Unverified historical agent evidence');
  assert.ok(!summary.includes(claim) && history.includes(claim));
  assert.deepEqual(saved, before);
});

test('historical strategy rationale never replaces missing Judge reasons', () => {
  const saved = structuredClone(record);
  saved.report.reasons = [];
  saved.report.originalStrategies[0].rationale = 'Unsupported forecast.';
  assert.deepEqual(analysisViewData(saved).recommendation.reasons, []);
  assert.ok(!reportMarkdown(saved).split('## Original strategies')[0].includes('Unsupported forecast.'));
});
