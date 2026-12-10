import { testStore } from './support/store.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { atomicRename, isValidStore } from '../backend/store.js';
import { decisionIntegrityIssues, agentOutputIssues } from '../backend/validation.js';

async function tempStore(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-store-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return { directory, store: await testStore(directory).init() };
}

function knownTitleCutoffStore() {
  const timestamp = '2026-12-01T00:00:00.000Z';
  const strategistOutput = {
    objectives: ['Keep the plan realistic.'],
    strategies: [
      { id: 'strategy-a', title: 'Balanced plan ending whilecontin', description: 'The complete strategy description remains available for historical display.', rationale: 'It balances the stated priorities.', tradeoffs: ['Progress may be slower.'] },
      { id: 'strategy-b', title: 'Alternative plan', description: 'Use a different path.', rationale: 'It has a distinct emphasis.', tradeoffs: ['It has a different risk.'] },
    ],
    recommendedStrategyId: 'strategy-a', confidence: 0.75, knownFacts: [], assumptions: [],
  };
  return {
    version: 1,
    settings: { ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen3:4b', timeoutMs: 120_000, style: 'balanced' },
    decisions: [{
      id: 'historical-title-cutoff', title: 'Persisted title compatibility', question: 'Which plan fits?',
      status: 'failed', integrityVersion: 3, createdAt: timestamp, updatedAt: timestamp,
      stages: { strategist: { status: 'completed', output: strategistOutput } },
    }],
  };
}

test('JSON persistence survives a new store instance and supports search/update/delete', async (t) => {
  const { directory, store } = await tempStore(t);
  await store.addDecision({ id: 'abc', title: 'Career move', question: 'Change jobs?', status: 'completed', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
  await store.updateSettings({ model: 'qwen3:4b' });
  const reopened = await testStore(directory).init();
  assert.equal((await reopened.getDecision('abc')).title, 'Career move');
  assert.equal((await reopened.getSettings()).model, 'qwen3:4b');
  assert.equal((await reopened.listDecisions('career')).length, 1);
  assert.equal(await reopened.deleteDecision('abc'), true);
  assert.equal(await reopened.getDecision('abc'), null);
});

test('atomic replacement retries transient Windows rename contention without dropping the write', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-atomic-rename-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const source = path.join(directory, 'forkcast.json.tmp');
  const destination = path.join(directory, 'forkcast.json');
  await fs.writeFile(source, 'new complete store');
  await fs.writeFile(destination, 'previous complete store');
  let attempts = 0;
  await atomicRename(source, destination, {
    rename: async (...args) => {
      attempts += 1;
      if (attempts < 3) throw Object.assign(new Error('transient sharing violation'), { code: 'EPERM' });
      return fs.rename(...args);
    },
    delay: async () => {},
  });
  assert.equal(attempts, 3);
  assert.equal(await fs.readFile(destination, 'utf8'), 'new complete store');
  await assert.rejects(fs.access(source));
});

test('invalid file is quarantined and interrupted runs are marked safely', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-corrupt-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, 'forkcast.json'), '{not json');
  const recovered = await testStore(directory).init();
  assert.equal((await recovered.getSettings()).model, 'qwen3:4b');
  const files = await fs.readdir(directory);
  assert.ok(files.some((name) => name.startsWith('forkcast.json.invalid-')));

  await recovered.addDecision({ id: 'active', title: 'Interrupted run', question: 'Question?', status: 'running', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  const afterRestart = await testStore(directory).init();
  assert.equal((await afterRestart.getDecision('active')).status, 'interrupted');
});

test('legacy saved decisions without integrity metadata remain valid and readable', () => {
  const legacy = {
    version: 1,
    settings: { ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen3:4b', timeoutMs: 120000, style: 'balanced' },
    decisions: [{
      id: 'legacy-1', title: 'Earlier decision', question: 'What should I choose?', status: 'completed',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }],
  };
  assert.equal(isValidStore(legacy), true);
});

test('store loading preserves older decisions that contain placeholder strings', () => {
  const historical = {
    version: 1,
    settings: { ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen3:4b', timeoutMs: 120_000, style: 'balanced' },
    decisions: [{
      id: 'historical-placeholder', title: 'Saved historical analysis', question: 'What should I choose?',
      status: 'failed', error: 'A later agent stage failed.', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', integrityVersion: 2,
      stages: { strategist: { status: 'completed', output: {
        objectives: ['Reduce risk'], strategies: [
          { id: 'a', title: 'Option A', description: 'Use option A.', rationale: 'Known fit.', tradeoffs: ['Longer'] },
          { id: 'b', title: 'Option B', description: 'Use option B.', rationale: 'Direct fit.', tradeoffs: ['Riskier'] },
        ], recommendedStrategyId: 'a', confidence: 0.5, knownFacts: ['A date was supplied'], assumptions: ['...'],
      } } },
    }],
  };
  assert.equal(isValidStore(historical), true);
});

test('persisted title compatibility is limited to the known cutoff and never relaxes new Strategist validation', async (t) => {
  const historical = knownTitleCutoffStore();
  const strategistOutput = historical.decisions[0].stages.strategist.output;

  assert.ok(agentOutputIssues('strategist', strategistOutput).some((issue) => /strategies\[0\]\.title must end in a complete word/.test(issue)));
  assert.equal(isValidStore(historical), true, 'the saved record is accepted only through store compatibility');

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-title-compat-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, 'forkcast.json'), JSON.stringify(historical));
  const loaded = await testStore(directory).init();
  assert.deepEqual(await loaded.getDecision('historical-title-cutoff'), historical.decisions[0]);

  const otherwiseInvalid = structuredClone(historical);
  otherwiseInvalid.decisions[0].stages.strategist.output.confidence = 1.01;
  assert.equal(isValidStore(otherwiseInvalid), false, 'unrelated schema failures remain rejected');
});

test('store loading preserves version-2 decisions saved before Devil\'s Advocate coverage was enforced', () => {
  const strategies = [
    { id: 'option-a', title: 'Option A', description: 'Take the first path.', rationale: 'It fits the stated goal.' },
    { id: 'option-b', title: 'Option B', description: 'Take the second path.', rationale: 'It moves faster.' },
  ];
  const historical = {
    version: 1,
    settings: { ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen3:4b', timeoutMs: 120_000, style: 'balanced' },
    decisions: [{
      id: 'historical-partial-run', title: 'Saved analysis', question: 'Which path should I choose?',
      status: 'failed', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', integrityVersion: 2,
      stages: {
        strategist: { status: 'completed', output: {
          objectives: [], strategies, recommendedStrategyId: 'option-a', confidence: 0.6, knownFacts: [], assumptions: [],
        } },
        devilsAdvocate: { status: 'completed', output: {
          challenges: [{
            challengeId: 'challenge-01', strategyId: 'option-a', weakness: 'A known weakness.',
            failureCondition: 'The first path loses support.', counterargument: 'It may still meet the deadline.', mitigation: 'Set a review checkpoint.',
          }],
          blindSpots: [], alternativeInterpretation: 'Timing may be the central issue.', assumptionsToTest: [],
        } },
      },
    }],
  };
  assert.equal(isValidStore(historical), true);
});

test('store loads a complete version-2 decision with legacy Judge and report confidence percentages', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-v2-complete-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const originalStrategies = [
    { id: 'option-a', title: 'Measured launch', description: 'Validate demand before expanding.', rationale: 'Limits early risk.', tradeoffs: ['Growth may be slower.'] },
    { id: 'option-b', title: 'Broad launch', description: 'Launch to a wider audience.', rationale: 'May find demand sooner.', tradeoffs: ['Requires more capacity.'] },
  ];
  const revisedStrategies = structuredClone(originalStrategies);
  const analystEvaluations = [
    { strategyId: 'option-a', strengths: ['Tests demand early.'], opportunities: ['Learn from first users.'], risks: ['Adoption may be slow.'], assumptions: ['Users will give feedback.'], unknowns: ['Conversion rate.'], score: 82 },
    { strategyId: 'option-b', strengths: ['Can reach more users.'], opportunities: ['Faster market signal.'], risks: ['Support load may rise.'], assumptions: ['Infrastructure can scale.'], unknowns: ['Peak usage.'], score: 74 },
  ];
  const challenges = [
    { challengeId: 'challenge-01', strategyId: 'option-a', weakness: 'Small tests may not represent the market.', failureCondition: 'Early feedback comes only from existing contacts.', counterargument: 'Focused interviews can reveal useful needs.', mitigation: 'Recruit users outside the current network.' },
    { challengeId: 'challenge-02', strategyId: 'option-b', weakness: 'A broad launch may overwhelm support.', failureCondition: 'Requests exceed the available response capacity.', counterargument: 'A wider launch can reveal demand quickly.', mitigation: 'Set a launch cap and support schedule.' },
  ];
  const scenarioAnalysis = {
    scenarios: ['optimistic', 'realistic', 'pessimistic'].map((type) => ({
      type, outcome: `${type} demand case.`, assumptions: ['The product remains available.'],
      consequences: ['The team learns from usage.'], earlyWarnings: ['Feedback volume changes.'],
      strategyOutcomes: revisedStrategies.map(({ id }) => ({
        strategyId: id, outcome: `${type} outcome for ${id}.`, assumptions: ['The launch plan is followed.'],
        consequences: ['The team receives a market signal.'], earlyWarnings: ['Engagement falls.'],
      })),
    })),
    strongestOption: 'option-a', fragilityFactors: ['The initial user sample may be small.'],
    viableStrategyIds: ['option-a', 'option-b'], excludedStrategies: [],
  };
  const rankings = [
    { strategyId: 'option-a', score: 82, rank: 1 },
    { strategyId: 'option-b', score: 74, rank: 2 },
  ];
  const judgeOutput = {
    executiveSummary: 'Start with a measured launch and review early evidence.',
    recommendedStrategyId: 'option-a', recommendation: 'Validate demand with a focused early-user cohort.',
    confidence: { level: 'medium', score: 74, rationale: 'The goal is clear, while conversion remains uncertain.' },
    reasons: ['The approach tests demand before a broad launch.'],
    alternatives: [{ strategyId: 'option-b', whyNot: 'A broad launch increases support exposure before demand is known.' }],
    riskAnalysis: [{ risk: 'The initial user sample may be unrepresentative.', severity: 'medium', mitigation: 'Recruit users from several channels.' }],
    assumptions: ['The team can conduct user interviews.'], uncertainties: ['The conversion rate.'],
    actionPlan: [{ timeframe: 'Week one', action: 'Recruit a varied group of early users.' }],
    analystScoreReview: {
      topScoringStrategyIds: ['option-a'], selectedStrategyId: 'option-a', selectedScore: 82,
      overrideReason: '', ranking: rankings,
    },
    agentDisagreements: [],
  };
  const challengeResolutions = challenges.map((challenge) => ({
    challengeId: challenge.challengeId, disposition: 'accepted',
    rationale: 'Add a check that directly addresses this risk.',
  }));
  const report = {
    ...structuredClone(judgeOutput),
    originalStrategies: structuredClone(originalStrategies), revisedStrategies: structuredClone(revisedStrategies),
    comparativeScores: structuredClone(rankings),
    strategyTracking: {
      originalStrategyIds: ['option-a', 'option-b'], revisedStrategyIds: ['option-a', 'option-b'],
      lineage: [{ originalId: 'option-a', revisedId: 'option-a' }, { originalId: 'option-b', revisedId: 'option-b' }],
    },
    challengeResolutions: challenges.map((challenge, index) => ({
      challengeId: challenge.challengeId, strategyId: challenge.strategyId,
      disposition: challengeResolutions[index].disposition, rationale: challengeResolutions[index].rationale,
      challenge: challenge.weakness, failureCondition: challenge.failureCondition, mitigation: challenge.mitigation,
    })),
    scenarioAnalysis: structuredClone(scenarioAnalysis),
  };
  const completedAt = '2026-01-02T00:00:00.000Z';
  const completedStage = (output) => ({ status: 'completed', output, startedAt: completedAt, completedAt });
  const decision = {
    id: 'historical-v2-complete', title: 'Early-user launch decision',
    question: 'How should the product launch be prioritized?', context: 'A small team has limited support capacity.',
    objectives: 'Learn whether users need the product.', constraints: ['Limited support time.'],
    alternatives: ['Measured launch', 'Broad launch'], status: 'completed', integrityVersion: 2,
    createdAt: completedAt, updatedAt: completedAt, completedAt,
    stages: {
      strategist: completedStage({
        objectives: ['Validate demand safely.'], strategies: structuredClone(originalStrategies),
        recommendedStrategyId: 'option-a', confidence: 0.8, knownFacts: ['The team is small.'], assumptions: ['Users are reachable.'],
      }),
      analyst: completedStage({
        evaluations: structuredClone(analystEvaluations), keyUnknowns: ['Conversion rate.'],
        comparisons: ['A measured launch controls support load.'],
      }),
      devilsAdvocate: completedStage({
        challenges: structuredClone(challenges), blindSpots: ['Channel bias.'],
        alternativeInterpretation: 'The key choice may be how quickly to learn.', assumptionsToTest: ['Users will respond to interviews.'],
      }),
      revision: completedStage({
        objectives: ['Validate demand safely.'], strategies: structuredClone(revisedStrategies),
        recommendedStrategyId: 'option-a', confidence: 0.82, knownFacts: ['The team is small.'],
        assumptions: ['Users are reachable.'], responseToCriticism: 'Added recruitment outside existing contacts.',
        challengeResolutions: structuredClone(challengeResolutions),
      }),
      simulator: completedStage(scenarioAnalysis),
      judge: completedStage(judgeOutput),
    },
    strategyTracking: {
      originalStrategyIds: ['option-a', 'option-b'], revisedStrategyIds: ['option-a', 'option-b'],
      lineage: [{ originalId: 'option-a', revisedId: 'option-a' }, { originalId: 'option-b', revisedId: 'option-b' }],
    },
    report,
  };
  const completedWithLegacyTitle = structuredClone(decision);
  completedWithLegacyTitle.id = 'historical-v3-complete-title-cutoff';
  completedWithLegacyTitle.integrityVersion = 3;
  completedWithLegacyTitle.stages.strategist.output.strategies[0].title = 'Scope the pilot whilecontin';
  completedWithLegacyTitle.report.originalStrategies[0].title = 'Scope the pilot whilecontin';
  completedWithLegacyTitle.stages.judge.output.confidence.score = 0.74;
  completedWithLegacyTitle.report.confidence.score = 0.74;
  assert.ok(agentOutputIssues('strategist', completedWithLegacyTitle.stages.strategist.output).some((issue) => /complete word/.test(issue)));
  const fixture = {
    version: 1,
    settings: { ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen3:4b', timeoutMs: 120_000, style: 'balanced' },
    decisions: [decision, completedWithLegacyTitle, knownTitleCutoffStore().decisions[0]],
  };
  for (const [stage, saved] of Object.entries(decision.stages)) {
    assert.deepEqual(agentOutputIssues(stage, saved.output, { allowPlaceholders: true, allowLegacyConfidencePercent: true }), [], `${stage} schema`);
  }
  assert.deepEqual(agentOutputIssues('report', report, { allowPlaceholders: true, allowLegacyConfidencePercent: true }), [], 'report schema');
  assert.deepEqual(decisionIntegrityIssues(decision, { allowLegacyChallengeCoverage: true }), [], 'completed decision cross-stage integrity');
  await fs.writeFile(path.join(directory, 'forkcast.json'), JSON.stringify(fixture));

  const reopened = await testStore(directory).init();
  const saved = await reopened.getDecision(decision.id);
  assert.deepEqual(saved, decision);
  for (const historical of fixture.decisions.slice(1)) {
    assert.deepEqual(await reopened.getDecision(historical.id), historical);
  }
  assert.equal(saved.stages.judge.output.confidence.score, 74);
  assert.equal(saved.report.confidence.score, 74);
  const files = await fs.readdir(directory);
  assert.deepEqual(files.filter((name) => name.startsWith('forkcast.json.invalid-')), []);
  const invalidCompletion = structuredClone(decision);
  invalidCompletion.id = 'new-invalid-completion';
  invalidCompletion.status = 'failed';
  invalidCompletion.integrityVersion = 3;
  invalidCompletion.report.executiveSummary = 'string';
  invalidCompletion.report.recommendation = 'string';

  await reopened.addDecision(invalidCompletion);

  await assert.rejects(
    reopened.updateDecision(invalidCompletion.id, { status: 'completed' }),
    /placeholder-free Judge and report outputs/,
  );

  assert.equal(
    (await reopened.getDecision(invalidCompletion.id)).status,
    'failed',
  );
});

test('store rejects new version-3 completions with placeholder Judge or report text', async (t) => {
  const { store } = await tempStore(t);

  const decision = {
    id: 'new-invalid-completion',
    title: 'Test decision',
    question: 'Which strategy should be selected?',
    status: 'failed',
    integrityVersion: 3,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    stages: {
      judge: {
        status: 'completed',
        output: {
          executiveSummary: 'A valid decision summary.',
          recommendation: 'string',
        },
      },
    },
    report: {
      executiveSummary: 'A valid decision summary.',
      recommendation: 'A valid recommendation.',
    },
  };

  await store.addDecision(decision);

  await assert.rejects(
    store.updateDecision(decision.id, { status: 'completed' }),
    /placeholder-free Judge and report outputs/,
  );

  assert.equal((await store.getDecision(decision.id)).status, 'failed');
});

test('OLLAMA_TIMEOUT_MS overrides a persisted timeout without changing decision history', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-timeout-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const original = {
    version: 1,
    settings: { ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen3:4b', style: 'balanced', timeoutMs: 120_000 },
    decisions: [],
  };
  await fs.writeFile(path.join(directory, 'forkcast.json'), JSON.stringify(original));
  execFileSync(process.execPath, ['--input-type=module', '-e', "import { JsonStore } from './backend/store.js'; const store=await new JsonStore().init(); console.log((await store.getSettings()).timeoutMs);"], {
    cwd: process.cwd(), env: { ...process.env, DATA_DIR: directory, OLLAMA_TIMEOUT_MS: '240000' }, encoding: 'utf8',
  });
  const after = JSON.parse(await fs.readFile(path.join(directory, 'forkcast.json'), 'utf8'));
  assert.equal(after.settings.timeoutMs, 240_000);
  assert.deepEqual(after.decisions, original.decisions);
});
