import { evaluateDecision } from '../../backend/decision-integrity.js';
import { judgeRequirementTargets } from '../../backend/judge-requirements.js';

const a = { id: 'pilot', title: 'Limited pilot', description: 'Start with a small, reversible pilot.', rationale: 'Learns from a smaller rollout.', tradeoffs: ['Slower full rollout'] };
const b = { id: 'launch', title: 'Full launch', description: 'Deploy the whole program at once.', rationale: 'Delivers sooner where demand is established.', tradeoffs: ['Greater up-front commitment'] };
const ranked = [{ strategyId: 'launch', score: 82, rank: 1 }, { strategyId: 'pilot', score: 70, rank: 2 }];
const evaluations = ranked.map((entry) => ({ ...entry, strengths: ['Familiar delivery sequence'], risks: ['Unproven adoption'],
  opportunities: [], assumptions: ['Staffing holds'], unknowns: ['Timing of demand'] }));
const ledger = {
  unit: 'INR', month: 6, recognizedRevenue: 300000, cashReceipts: 30000, additionalExpenses: 140000,
  fundingReceived: 0, debtProceeds: 30000, debtRepayments: 10000,
  basis: 'Assumes signed invoices remain unpaid through close and scheduled debt repayments go ahead.',
};
const requirement = { id: 'reserve', label: 'Minimum reserve', metric: 'cash_reserve', unit: 'INR', month: 6, value: 200000, operator: '>=', kind: 'hard' };
const effort = { id: 'delivery', label: 'Delivery effort objective', metric: 'delivery_effort', unit: 'hours', value: 14, operator: '<=', kind: 'objective' };
const time = { id: 'response', label: 'Response time limit', metric: 'latency', unit: 'ms', value: 140, operator: '<=', kind: 'hard', scope: 'baseline' };
const projection = (value) => ({ metric: 'delivery_effort', unit: 'hours', value, basis: 'Assumes the assigned team follows the documented deployment checklist.' });
const stage = (output) => ({ status: 'completed', output, completedAt: '2026-11-08T09:00:00.000Z' });

function fixture(id, title, measures, financial = false, historical = false) {
  const strategies = financial ? [
    { ...a, projections: [projection(12)], cashFlows: [ledger] },
    { ...b, projections: [projection(17)] },
  ] : [a, b];
  const scenarios = financial ? ['optimistic', 'realistic', 'pessimistic'].map((type, index) => ({
    type, outcome: ['A supplier defers an invoice.', 'Scheduled expenses clear on time.', 'The team delays the next release.'][index],
    assumptions: [], consequences: [], earlyWarnings: [],
    strategyOutcomes: strategies.map(({ id: strategyId }) => ({
      strategyId, outcome: ['The initial group adopts the service.', 'The team completes its scheduled review.', 'Unplanned work pushes the release back.'][index],
      assumptions: ['The allocated team remains available.'], earlyWarnings: ['The next delivery milestone slips.'], consequences: [], risks: ['Demand can vary.'],
      ...(strategyId === 'pilot' && index < 2 ? { cashFlows: [{ ...ledger, additionalExpenses: index === 0 ? 125000 : 140000 }] } : {}),
      ...(index === 1 ? { projections: [projection(strategyId === 'pilot' ? 12 : 17)] } : {}),
    })),
  })) : [];
  const simulator = { scenarios, strongestOption: 'pilot', viableStrategyIds: ['pilot', 'launch'], excludedStrategies: [] };
  const challenge = { challengeId: 'challenge-01', strategyId: 'pilot', weakness: 'Demand has not been confirmed.', failureCondition: 'Very few customers try the pilot.',
    counterargument: 'The pilot can be scaled down if demand is low.', mitigation: 'Confirm demand with commitments.' };
  const outputs = {
    strategist: { strategies: [a, b], recommendedStrategyId: 'pilot', knownFacts: [], assumptions: [] },
    analyst: { evaluations, comparisons: ['The launch has more up-front work.'], keyUnknowns: ['Demand'] },
    devilsAdvocate: { challenges: [challenge], alternativeInterpretation: 'Demand may be the main constraint.' },
    revision: { strategies, recommendedStrategyId: 'pilot', knownFacts: [], assumptions: [], challengeResolutions: [] },
    simulator,
    judge: { recommendedStrategyId: 'pilot' },
  };
  const record = {
    id, title, question: 'Which rollout balances delivery and operational risk?', status: 'completed', integrityVersion: historical ? 2 : 7,
    createdAt: '2026-11-08T08:00:00.000Z', updatedAt: '2026-11-08T09:00:00.000Z', completedAt: '2026-11-08T09:00:00.000Z',
    constraints: [], alternatives: [], measures, stages: Object.fromEntries(Object.entries(outputs).map(([key, value]) => [key, stage(value)])),
  };
  if (historical) record.stages = {};
  else record.assessment = evaluateDecision(record, outputs);
  record.report = {
    executiveSummary: 'Review the pilot before expanding.', recommendedStrategyId: 'pilot', recommendation: 'Start with a limited pilot.',
    confidence: { level: 'medium', score: historical ? 70 : .7, rationale: 'Demand needs further evidence.' },
    reasons: ['The pilot can be reviewed before expansion.'], alternatives: [], riskAnalysis: [], assumptions: [], uncertainties: [],
    originalStrategies: [a, b], revisedStrategies: strategies, comparativeScores: ranked, scenarioAnalysis: simulator,
    ...(record.assessment ? { requirementTargets: judgeRequirementTargets(record.assessment, 'pilot') } : {}),
  };
  if (!historical) record.stages.judge = stage(record.report);
  return record;
}

export function intelligenceFixtures() {
  return [
    fixture('qa-finance', 'QA financial rollout', {
      facts: [
        { metric: 'starting_capital', unit: 'INR', value: 1000000 }, { metric: 'monthly_fixed_expenses', unit: 'INR', value: 120000 },
        { metric: 'decision_horizon', unit: 'months', value: 6 },
      ], requirements: [requirement, effort],
    }, true),
    fixture('qa-service', 'QA service latency', { facts: [{ metric: 'latency', unit: 'ms', value: 160 }], requirements: [time] }),
    fixture('qa-legacy', 'QA historical report', undefined, false, true),
  ];
}
