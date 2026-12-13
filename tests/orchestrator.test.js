import { testStore } from './support/store.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isValidStore } from '../backend/store.js';
import { assembleDevilsAdvocateOutput, assembleJudgeOutput, assembleRevisionOutput, assembleSimulatorOutput, DecisionOrchestrator, devilsAdvocateSegmentBudget, normalizeJudgeScoreReview, stageOutputBudget } from '../backend/orchestrator.js';
import { devilsAdvocateChallengeSchemaForStrategyIds, devilsAdvocateMetadataSchema, judgeConfidenceReasonsSchema, judgeSchemaForStrategyIds, judgeSummarySchema, outputSchemas, revisionChallengeResolutionSchemaForIds, revisionEvidenceMetadataSchema, revisionRecommendationMetadataSchemaForStrategyIds, revisionStrategySchemaForId } from '../backend/agents/schemas.js';
import { OllamaClient, OllamaError } from '../backend/ollama.js';
import { InferenceTelemetryStore } from '../backend/inference-telemetry.js';
import { ComponentCheckpointStore } from '../backend/component-checkpoints.js';
import { agentOutputIssues, decisionIntegrityIssues, judgeAlternativeScoreIssues, validateAgentOutput, workflowOutputIssues } from '../backend/validation.js';
import { evaluateDecision } from '../backend/decision-integrity.js';
import { analysisViewData, executionStageLabel, reportMarkdown, scenarioText } from '../src/api.js';
import { smokeSimulator } from '../scripts/smoke-simulator.js';

const strategies = [
  { id: 'option-a', title: 'Take the gradual path', description: `${'Preserve this detail in the strategy handoff. '.repeat(7)}EXACT-STRATEGY-TAIL`, rationale: 'Limits downside while testing the fit.', tradeoffs: ['Takes longer'] },
  { id: 'option-b', title: 'Make the full change', description: 'Commit to the new direction.', rationale: 'Captures the full opportunity.', tradeoffs: ['Higher uncertainty'] },
];
const outputs = [
  { objectives: ['Preserve flexibility'], strategies, recommendedStrategyId: 'option-a', confidence: 0.7, knownFacts: ['The user has six months'], assumptions: ['Savings remain available'] },
  { evaluations: ['option-a', 'option-b'].map((strategyId, i) => ({ strategyId, strengths: ['Fits goal'], opportunities: ['Learn more'], risks: ['Delay'], assumptions: ['Budget available'], unknowns: ['Team response'], score: 70 - i * 5 })), keyUnknowns: ['Available savings'], comparisons: ['Option A limits exposure; Option B moves faster.'] },
  { challenges: [
    { strategyId: 'option-a', weakness: `${'Detailed challenge premise '.repeat(12)}EXACT-TAIL-CHALLENGE`, failureCondition: 'Progress stalls after three months.', counterargument: 'A clear deadline can reduce drift.', mitigation: 'Set a review date and exit criteria.' },
    { strategyId: 'option-b', weakness: 'The full change commits before fit is tested.', failureCondition: 'The new role lacks the expected support.', counterargument: 'A strong opportunity may justify a faster move.', mitigation: 'Confirm expectations and agree on a review point.' },
  ], blindSpots: ['Family impact'], alternativeInterpretation: 'The decision may be about timing rather than direction.', assumptionsToTest: ['The new path remains available'] },
  { objectives: ['Preserve flexibility'], strategies, recommendedStrategyId: 'option-a', confidence: 0.75, knownFacts: ['The user has six months'], assumptions: ['Savings remain available'], responseToCriticism: 'Added a firm checkpoint and measurable exit conditions.', challengeResolutions: [
    { challengeId: 'challenge-01', disposition: 'accepted', rationale: 'A checkpoint directly reduces the identified risk.' },
    { challengeId: 'challenge-02', disposition: 'accepted', rationale: 'Confirming expectations reduces the risk of a poor role fit.' },
  ] },
  { scenarios: [
    ['optimistic', 'Early support makes the transition easier than expected.'],
    ['realistic', 'The team needs time to build confidence in the change.'],
    ['pessimistic', 'Delays make it harder to assess whether to continue.'],
  ].map(([type, outcome]) => ({ type, outcome, assumptions: ['The timeline holds'], consequences: ['The user learns more'], earlyWarnings: ['The first checkpoint slips'], strategyOutcomes: strategies.map(({ id }) => ({ strategyId: id, outcome: `${outcome} The plan can be reassessed at its checkpoint.`, assumptions: ['The team has capacity for a review'], consequences: ['The user learns more'], earlyWarnings: ['The first checkpoint slips'], risks: ['Feedback may arrive too late.'] })) })), strongestOption: 'option-a', fragilityFactors: ['Time pressure'], viableStrategyIds: ['option-a', 'option-b'], excludedStrategies: [] },
  { executiveSummary: 'Use a measured, time-boxed transition.', recommendedStrategyId: 'option-a', recommendation: 'Test the change within a fixed six-month window.', confidence: { level: 'medium', score: 0.72, rationale: 'The goals are clear but financial details remain unknown.' }, reasons: ['A checkpoint limits drift.', 'The gradual route preserves flexibility.'], alternatives: [{ strategyId: 'option-b', whyNot: 'It commits before key details are known.' }], riskAnalysis: [], assumptions: ['Savings remain available.'], uncertainties: ['Employer response.'], actionPlan: [{ timeframe: 'This week', action: 'Define the first checkpoint and budget threshold.' }], analystScoreReview: { topScoringStrategyIds: ['option-a'], selectedStrategyId: 'option-a', selectedScore: 70, overrideReason: '', ranking: [{ strategyId: 'option-a', score: 70, rank: 1 }, { strategyId: 'option-b', score: 65, rank: 2 }] }, agentDisagreements: [] },
];

function revisionStrategyOutput(index = 0, value = outputs[3]) {
  return structuredClone(value.strategies[index]);
}

function revisionMetadataOutput(value = outputs[3]) {
  const { recommendedStrategyId, confidence, knownFacts, assumptions } = structuredClone(value);
  return { recommendedStrategyId, confidence, knownFacts, assumptions };
}

function revisionRecommendationOutput(value = outputs[3]) {
  const { recommendedStrategyId, confidence } = structuredClone(value);
  return { recommendedStrategyId, confidence };
}

function revisionEvidenceOutput(value = outputs[3]) {
  const { knownFacts, assumptions } = structuredClone(value);
  return { knownFacts, assumptions };
}

function simulatorClassificationOutput(value = outputs[4], includeCoverage = true) {
  const { viableStrategyIds, excludedStrategies, strongestOption, fragilityFactors } = structuredClone(value);
  return includeCoverage ? { viableStrategyIds, excludedStrategies, strongestOption, fragilityFactors } : { strongestOption, fragilityFactors };
}

function simulatorScenarioOutput(type, value = outputs[4]) {
  return structuredClone(value.scenarios.find((scenario) => scenario.type === type));
}

function judgeComponentOutput(phase, value = outputs[5]) {
  if (phase.startsWith('judge-selection')) return judgeSelectionOutput(value);
  if (phase.startsWith('judge-summary')) return { executiveSummary: structuredClone(value.executiveSummary), recommendation: structuredClone(value.recommendation) };
  if (phase.startsWith('judge-confidence-reasons')) return { confidence: structuredClone(value.confidence), reasons: structuredClone(value.reasons) };
  if (phase.startsWith('judge-alternatives')) return { alternatives: structuredClone(value.alternatives) };
  if (phase.startsWith('judge-risks')) return { riskAnalysis: structuredClone(value.riskAnalysis) };
  if (phase.startsWith('judge-assumptions')) return { assumptions: structuredClone(value.assumptions), uncertainties: structuredClone(value.uncertainties) };
  if (phase.startsWith('judge-actions')) return { actionPlan: structuredClone(value.actionPlan) };
  if (phase.startsWith('judge-disagreements')) return { agentDisagreements: structuredClone(value.agentDisagreements) };
  throw new Error(`Unexpected Judge component phase: ${phase}`);
}

function judgeSelectionOutput(value) {
  const selection = { overrideReason: value.analystScoreReview?.overrideReason ?? '' };
  if (Object.hasOwn(value, 'recommendedStrategyId')) selection.recommendedStrategyId = value.recommendedStrategyId;
  return selection;
}

function projectJudgeComponent(properties, value) {
  if (properties.executiveSummary) return judgeComponentOutput('judge-summary-initial', value);
  if (properties.confidence) return judgeComponentOutput('judge-confidence-reasons-initial', value);
  if (properties.recommendedStrategyId && properties.overrideReason) return judgeComponentOutput('judge-selection-initial', value);
  if (properties.alternatives) return judgeComponentOutput('judge-alternatives-initial', value);
  if (properties.riskAnalysis) return judgeComponentOutput('judge-risks-initial', value);
  if (properties.uncertainties) return judgeComponentOutput('judge-assumptions-initial', value);
  if (properties.actionPlan) return judgeComponentOutput('judge-actions-initial', value);
  if (properties.agentDisagreements) return judgeComponentOutput('judge-disagreements-initial', value);
  throw new Error('Unknown Judge component schema.');
}

function revisionResolutionOutput(value = outputs[3]) {
  return { challengeResolutions: structuredClone(value.challengeResolutions) };
}

function componentizedWorkflowResponse(options, devilsAdvocateInitial = outputs[2], devilsAdvocateRepair = devilsAdvocateInitial, values = outputs) {
  if (options.stage !== 'devilsAdvocate') return outputForStage(options, values);
  const selected = options.phase.endsWith('-semantic-repair') ? devilsAdvocateRepair : devilsAdvocateInitial;
  if (options.schema?.properties?.challenges) {
    const ids = options.schema.properties.challenges.items.properties.strategyId.enum;
    const response = {
      challenges: (selected.challenges ?? []).filter((challenge) => !challenge?.strategyId || ids.includes(challenge.strategyId))
        .map(({ challengeId, ...challenge }) => structuredClone(challenge)),
    };
    for (const [key, value] of Object.entries(selected)) {
      if (!['challenges', 'blindSpots', 'alternativeInterpretation', 'assumptionsToTest'].includes(key)) response[key] = structuredClone(value);
    }
    return response;
  }
  const response = {};
  for (const key of ['blindSpots', 'alternativeInterpretation', 'assumptionsToTest']) {
    if (Object.hasOwn(selected, key)) response[key] = structuredClone(selected[key]);
  }
  return response;
}

function devilsAdvocateChallengeOutput(value, ids = value.challenges.map((challenge) => challenge.strategyId)) {
  const response = {
    challenges: (value.challenges ?? []).filter((challenge) => !challenge?.strategyId || ids.includes(challenge.strategyId))
      .map(({ challengeId, ...challenge }) => structuredClone(challenge)),
  };
  for (const [key, item] of Object.entries(value)) {
    if (!['challenges', 'blindSpots', 'alternativeInterpretation', 'assumptionsToTest'].includes(key)) response[key] = structuredClone(item);
  }
  return response;
}

function devilsAdvocateMetadataOutput(value) {
  const response = {};
  for (const key of ['blindSpots', 'alternativeInterpretation', 'assumptionsToTest']) {
    if (Object.hasOwn(value, key)) response[key] = structuredClone(value[key]);
  }
  return response;
}

function workflowResponsesAfterDevilsAdvocate(values = outputs) {
  return [
    revisionStrategyOutput(0, values[3]), revisionStrategyOutput(1, values[3]),
    revisionRecommendationOutput(values[3]), revisionEvidenceOutput(values[3]),
    revisionResolutionOutput(values[3]), simulatorClassificationOutput(values[4], false),
    ...['optimistic', 'realistic', 'pessimistic'].map((type) => simulatorScenarioOutput(type, values[4])),
    ...['judge-selection-initial', 'judge-summary-initial', 'judge-confidence-reasons-initial', 'judge-alternatives-initial', 'judge-risks-initial', 'judge-assumptions-initial', 'judge-actions-initial']
      .map((phase) => judgeComponentOutput(phase, values[5])),
  ];
}

function mockWorkflowWithDevilsAdvocate(initial, repaired = initial, values = outputs, onCall = null) {
  return {
    chatJSON: async (prompt, options) => {
      onCall?.(prompt, options);
      if (options.stage === 'devilsAdvocate') return componentizedWorkflowResponse(options, initial, repaired, values);
      return outputForStage(options, values);
    },
  };
}

function fiveStrategyOutputs() {
  const fiveStrategies = ['option-a', 'option-b', 'option-c', 'option-d', 'option-e'].map((id, index) => ({
    id, title: `Strategy ${index + 1}`, description: `A distinct plan for ${id}.`,
    rationale: `This plan supports the decision goal through ${id}.`, tradeoffs: ['Requires focused execution'],
  }));
  const strategist = { ...structuredClone(outputs[0]), strategies: fiveStrategies, recommendedStrategyId: 'option-a' };
  const analyst = {
    evaluations: fiveStrategies.map(({ id }, index) => ({
      strategyId: id, strengths: ['Can be tested'], opportunities: ['Learn from results'], risks: ['Time is limited'],
      assumptions: ['Capacity is available'], unknowns: ['Demand remains uncertain'], score: 80 - index * 5,
    })),
    keyUnknowns: ['Available time'], comparisons: ['Options differ in risk and speed.'],
  };
  const devil = {
    challenges: fiveStrategies.map(({ id }, index) => ({
      challengeId: `challenge-${String(index + 1).padStart(2, '0')}`, strategyId: id,
      weakness: `${id} lacks a clear early test.`, failureCondition: `${id} shows no measurable progress.`,
      counterargument: `${id} may still provide valuable learning.`, mitigation: `Review ${id} against a fixed checkpoint.`,
    })),
    blindSpots: ['Available time may change.'],
    alternativeInterpretation: 'The decision may be about sequencing effort rather than choosing one path.',
    assumptionsToTest: ['The user can sustain the selected pace.'],
  };
  return [strategist, analyst, devil, outputs[3], outputs[4], outputs[5]];
}

function outputForStage(options, values = outputs, judgeOutput = values[5]) {
  if (options.stage === 'revision') {
    const strategyMatch = options.phase.match(/^revision-strategy-(\d+)/);
    if (strategyMatch) return revisionStrategyOutput(Number(strategyMatch[1]) - 1, values[3]);
    if (options.phase.startsWith('revision-metadata-recommendation')) return revisionRecommendationOutput(values[3]);
    if (options.phase.startsWith('revision-metadata-evidence')) return revisionEvidenceOutput(values[3]);
    return revisionResolutionOutput(values[3]);
  }
  if (options.stage === 'simulator') {
    if (options.phase.startsWith('simulator-classification')) return simulatorClassificationOutput(values[4], Boolean(options.schema?.properties?.viableStrategyIds));
    const type = options.phase.match(/^simulator-(optimistic|realistic|pessimistic)/)?.[1];
    return simulatorScenarioOutput(type, values[4]);
  }
  if (options.stage === 'judge') return judgeComponentOutput(options.phase, judgeOutput);
  if (options.stage === 'devilsAdvocate') {
    if (options.schema?.properties?.challenges) {
      const strategyIds = options.schema.properties.challenges.items.properties.strategyId.enum;
      return { challenges: values[2].challenges.filter((challenge) => strategyIds.includes(challenge.strategyId)).map(({ challengeId, ...challenge }) => challenge) };
    }
    if (options.schema?.properties?.alternativeInterpretation) {
      return {
        blindSpots: structuredClone(values[2].blindSpots),
        alternativeInterpretation: values[2].alternativeInterpretation,
        assumptionsToTest: structuredClone(values[2].assumptionsToTest),
      };
    }
  }
  return structuredClone(({ strategist: values[0], analyst: values[1], devilsAdvocate: values[2] })[options.stage]);
}

async function createStore(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-orchestrator-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return await testStore(directory).init();
}

async function waitFor(job, timeout = 2000) {
  const started = Date.now();
  while (!job.done && Date.now() - started < timeout) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(job.done, true, 'analysis job should finish');
}

function remapStrategyIds(value, idMap) {
  if (Array.isArray(value)) return value.map((item) => remapStrategyIds(item, idMap));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remapStrategyIds(item, idMap)]));
  }
  return typeof value === 'string' ? (idMap.get(value) ?? value) : value;
}

function createMockOllamaProvider(judgeContents, requests) {
  let stageIndex = 0;
  let judgeIndex = 0;
  let revisionStrategyIndex = 0;
  let normalIndex = 0;
  const settings = async () => ({
    ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen3:4b', timeoutMs: 10_000, style: 'balanced',
  });
  const fetchMock = async (_url, options) => {
    const request = JSON.parse(options.body);
    requests.push(request);
    const properties = request.format?.properties ?? {};
    const propertyNames = Object.keys(properties);
    const isJudge = propertyNames.includes('executiveSummary') || (properties.confidence?.type === 'object' && propertyNames.includes('reasons')) || (propertyNames.includes('recommendedStrategyId') && propertyNames.includes('overrideReason')) || propertyNames.includes('alternatives') || propertyNames.includes('riskAnalysis') || propertyNames.includes('uncertainties') || propertyNames.includes('actionPlan') || propertyNames.includes('agentDisagreements');
    const isRevisionStrategy = Array.isArray(request.format?.properties?.id?.enum);
    const revisionMetadataProperties = propertyNames;
    const isRecommendationMetadata = revisionMetadataProperties.length === 2 && revisionMetadataProperties.includes('recommendedStrategyId');
    const isEvidenceMetadata = revisionMetadataProperties.length === 2 && revisionMetadataProperties.includes('knownFacts');
    const isCriticismMetadata = revisionMetadataProperties.length === 1 && revisionMetadataProperties[0] === 'responseToCriticism';
    const isRevisionResolutions = Boolean(request.format?.properties?.challengeResolutions);
    const isSimulatorClassification = Boolean(properties.strongestOption && properties.fragilityFactors);
    const isSimulatorScenario = Array.isArray(properties.type?.enum) && ['optimistic', 'realistic', 'pessimistic'].includes(properties.type.enum[0]);
    const isDevilsAdvocateChallenge = Boolean(properties.challenges?.items?.properties?.strategyId?.enum);
    const isDevilsAdvocateMetadata = Boolean(properties.alternativeInterpretation);
    let value;
    let doneReason = 'stop';
    if (isJudge) {
      const judgeContent = judgeContents[Math.min(judgeIndex++, judgeContents.length - 1)];
      if (judgeContent && typeof judgeContent === 'object' && judgeContent.__rawResponse === true) {
        value = judgeContent.content;
        doneReason = judgeContent.doneReason ?? 'stop';
      } else if (typeof judgeContent === 'string') {
        try { value = projectJudgeComponent(properties, JSON.parse(judgeContent)); }
        catch { value = judgeContent; }
      } else value = projectJudgeComponent(properties, judgeContent);
    }
    else if (isRevisionStrategy) value = revisionStrategyOutput(revisionStrategyIndex++);
    else if (isRecommendationMetadata) value = revisionRecommendationOutput();
    else if (isEvidenceMetadata) value = revisionEvidenceOutput();
    else if (isCriticismMetadata) value = revisionCriticismOutput();
    else if (isRevisionResolutions) value = revisionResolutionOutput();
    else if (isSimulatorClassification) value = simulatorClassificationOutput(outputs[4], Boolean(properties.viableStrategyIds));
    else if (isSimulatorScenario) value = simulatorScenarioOutput(properties.type.enum[0]);
    else if (isDevilsAdvocateChallenge) {
      const ids = properties.challenges.items.properties.strategyId.enum;
      value = { challenges: outputs[2].challenges.filter((challenge) => ids.includes(challenge.strategyId)).map(({ challengeId, ...challenge }) => challenge) };
    }
    else if (isDevilsAdvocateMetadata) value = {
      blindSpots: outputs[2].blindSpots,
      alternativeInterpretation: outputs[2].alternativeInterpretation,
      assumptionsToTest: outputs[2].assumptionsToTest,
    };
    else {
      const normalIndexes = [0, 1];
      value = outputs[normalIndexes[normalIndex++]];
    }
    const content = typeof value === 'string' ? value : JSON.stringify(value);
    return new Response(JSON.stringify({
      model: 'qwen3:4b',
      created_at: new Date().toISOString(),
      message: { role: 'assistant', content },
      done: true,
      done_reason: doneReason,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return new OllamaClient(settings, fetchMock);
}

async function captureJudgeDiagnostics(run) {
  const originalWarn = console.warn;
  const events = [];
  console.warn = (...args) => {
    if (args[0] === '[forkcast-judge-diagnostic]') events.push(JSON.parse(args[1]));
    else originalWarn(...args);
  };
  try { return { result: await run(), events }; }
  finally { console.warn = originalWarn; }
}

test('Strategist semantic repair completes a truncated title from its description and preserves strategy lineage', async (t) => {
  const store = await createStore(t);
  const originalStrategies = structuredClone(outputs[0].strategies);
  const incompleteTitle = 'YouTube Intensive: Make The Elsewhere Files a major 90-day commitment, investing more time in research, storytelling, production and audience growth whilecontin';
  const calls = [];
  const ollama = { chatJSON: async (prompt, options) => {
    calls.push({ prompt, phase: options.phase, stage: options.stage });
    if (options.stage === 'strategist' && options.phase === 'initial') {
      const invalid = structuredClone(outputs[0]);
      invalid.strategies[1].title = incompleteTitle;
      return invalid;
    }
    if (options.stage === 'strategist' && options.phase === 'semantic-repair') {
      const repaired = structuredClone(outputs[0]);
      repaired.strategies[1].title = 'YouTube Intensive: publish weekly while continuing a focused job search';
      return repaired;
    }
    return outputForStage(options);
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Repair a complete strategy title', question: 'Which plan should I follow?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  const repair = calls.find((call) => call.stage === 'strategist' && call.phase === 'semantic-repair');
  const repairedStrategies = saved.stages.strategist.output.strategies;

  assert.equal(saved.status, 'completed', saved.error);
  assert.ok(calls.some((call) => call.stage === 'strategist' && call.phase === 'semantic-repair'));
  assert.ok(repair.prompt.includes('output.strategies[1].title must end in a complete word'));
  assert.ok(repair.prompt.includes(originalStrategies[1].description));
  assert.ok(repair.prompt.includes(originalStrategies[1].id));
  assert.equal(repair.prompt.includes(incompleteTitle), false, 'the malformed title should not be echoed into repair context');
  assert.deepEqual(repairedStrategies.map(({ id }) => id), originalStrategies.map(({ id }) => id));
  assert.deepEqual(repairedStrategies.map(({ description }) => description), originalStrategies.map(({ description }) => description));
  assert.equal(repairedStrategies[1].title, 'YouTube Intensive: publish weekly while continuing a focused job search');
  assert.deepEqual(saved.strategyTracking.originalStrategyIds, originalStrategies.map(({ id }) => id));
  assert.deepEqual(saved.strategyTracking.lineage.map(({ originalId, revisedId }) => [originalId, revisedId]), originalStrategies.map(({ id }) => [id, id]));
});
test('Strategist title repair rejects changes to strategy IDs or descriptions', async (t) => {
  for (const changedField of ['id', 'description']) {
    const store = await createStore(t);
    const ollama = { chatJSON: async (_prompt, options) => {
      if (options.stage === 'strategist' && options.phase === 'initial') {
        const invalid = structuredClone(outputs[0]);
        invalid.strategies[1].title = 'YouTube Intensive: invest in storytelling whilecontin';
        return invalid;
      }
      if (options.stage === 'strategist' && options.phase === 'semantic-repair') {
        const repaired = structuredClone(outputs[0]);
        repaired.strategies[1].title = 'A complete strategy title';
        repaired.strategies[1][changedField] = `Changed ${changedField} must not be accepted.`;
        return repaired;
      }
      return outputForStage(options);
    } };
    const orchestrator = new DecisionOrchestrator({ store, ollama });
    const record = await orchestrator.start({ title: `Reject changed strategy ${changedField}`, question: 'Which plan should I follow?' });
    await waitFor(orchestrator.jobs.get(record.id));
    const saved = await store.getDecision(record.id);

    assert.equal(saved.status, 'failed', changedField);
    assert.equal(saved.stages.strategist.status, 'failed', changedField);
    assert.equal(saved.stages.strategist.output, null, changedField);
    assert.match(saved.error, /must preserve every strategy ID, description, and array position exactly/, changedField);
    assert.equal(saved.stages.analyst.status, 'waiting', changedField);
  }
});

test('Judge schema enum contains exactly the revised IDs and is isolated per decision', () => {
  const first = judgeSchemaForStrategyIds(['alpha', 'beta', 'gamma']);
  const second = judgeSchemaForStrategyIds(['north', 'south']);
  assert.deepEqual(first.properties.recommendedStrategyId.enum, ['alpha', 'beta', 'gamma']);
  assert.deepEqual(second.properties.recommendedStrategyId.enum, ['north', 'south']);
  assert.equal(first.properties.recommendedStrategyId.type, 'string');
  assert.equal('enum' in outputSchemas.judge.properties.recommendedStrategyId, false);
  assert.notEqual(first, second);
  first.properties.recommendedStrategyId.enum.push('leak');
  assert.deepEqual(second.properties.recommendedStrategyId.enum, ['north', 'south']);
});

test('Devil\'s Advocate output budget scales with required strategy coverage', () => {
  assert.equal(stageOutputBudget('devilsAdvocate', 'concise', 5), 1400);
  assert.equal(stageOutputBudget('devilsAdvocate', 'balanced', 2), 1260);
  assert.equal(stageOutputBudget('devilsAdvocate', 'balanced', 5), 1800);
  assert.equal(stageOutputBudget('devilsAdvocate', 'balanced', 6), 1980);
  assert.equal(stageOutputBudget('devilsAdvocate', 'thorough', 6), 2300);
  assert.equal(stageOutputBudget('revision', 'balanced', 5), 1600, 'Revision budget is bounded for local inference');
  assert.equal(devilsAdvocateSegmentBudget('balanced', 2), 940);
  assert.equal(devilsAdvocateSegmentBudget('balanced', 1), 730);
});

test('Devil\'s Advocate assembly rejects missing, duplicate, and unknown strategy challenges', () => {
  const ids = ['option-a', 'option-b'];
  const challengeA = { strategyId: 'option-a', weakness: 'A weakness.', failureCondition: 'A failure condition.', counterargument: 'A counterargument.', mitigation: 'A mitigation.' };
  const challengeB = { ...challengeA, strategyId: 'option-b' };
  const metadata = devilsAdvocateMetadataOutput(outputs[2]);
  const valid = assembleDevilsAdvocateOutput(ids.map((id) => ({ id })), [{ challenges: [challengeA, challengeB] }], metadata);
  assert.deepEqual(valid.challenges.map((item) => [item.challengeId, item.strategyId]), [['challenge-01', 'option-a'], ['challenge-02', 'option-b']]);
  assert.deepEqual(agentOutputIssues('devilsAdvocate', valid), []);

  assert.throws(() => assembleDevilsAdvocateOutput(ids.map((id) => ({ id })), [{ challenges: [challengeA] }], metadata), /missing strategy challenges: option-b/);
  assert.throws(() => assembleDevilsAdvocateOutput(ids.map((id) => ({ id })), [{ challenges: [challengeA, challengeA] }], metadata), /duplicate strategy challenges: option-a/);
  assert.throws(() => assembleDevilsAdvocateOutput(ids.map((id) => ({ id })), [{ challenges: [challengeA, { ...challengeB, strategyId: 'unknown' }] }], metadata), /unknown strategy IDs: unknown/);
});

test('five Devil\'s Advocate strategies are generated in bounded groups and assembled into the unchanged full schema', async (t) => {
  const store = await createStore(t);
  const values = fiveStrategyOutputs();
  const requests = [];
  const ollama = { chatJSON: async (prompt, options) => {
    requests.push({ prompt, ...options });
    if (options.stage === 'strategist') return structuredClone(values[0]);
    if (options.stage === 'analyst') return structuredClone(values[1]);
    if (options.stage === 'devilsAdvocate') return componentizedWorkflowResponse(options, values[2], values[2], values);
    throw new Error('Stop after confirming Devil\'s Advocate persistence.');
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Five strategy segmentation', question: 'Which strategy fits the decision?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);

  const daRequests = requests.filter((request) => request.stage === 'devilsAdvocate');
  assert.deepEqual(daRequests.map((request) => request.segmentId), ['challenges-01', 'challenges-02', 'challenges-03', 'stage-metadata']);
  assert.deepEqual(daRequests.slice(0, 3).map((request) => request.schema.properties.challenges.items.properties.strategyId.enum), [
    ['option-a', 'option-b'], ['option-c', 'option-d'], ['option-e'],
  ]);
  assert.deepEqual(daRequests.map((request) => request.numPredict), [940, 940, 730, 600]);
  assert.doesNotMatch(daRequests[0].prompt, /Strategy 3|Strategy 4|Strategy 5/);
  assert.doesNotMatch(daRequests[1].prompt, /Strategy 1|Strategy 2|Strategy 5/);
  assert.equal(saved.stages.devilsAdvocate.status, 'completed');
  assert.deepEqual(saved.stages.devilsAdvocate.output.challenges.map(({ challengeId, strategyId }) => [challengeId, strategyId]),
    values[0].strategies.map(({ id }, index) => [`challenge-${String(index + 1).padStart(2, '0')}`, id]));
  assert.deepEqual(agentOutputIssues('devilsAdvocate', saved.stages.devilsAdvocate.output), []);
  assert.deepEqual(workflowOutputIssues('devilsAdvocate', saved.stages.devilsAdvocate.output, { strategist: values[0] }), []);
  assert.equal(saved.stages.revision.status, 'failed', 'the test deliberately stops after the completed Devil\'s Advocate stage');
});

test('Devil\'s Advocate keeps valid segments cached after failure and never persists a partial stage', async (t) => {
  const store = await createStore(t);
  const values = fiveStrategyOutputs();
  const segmentCalls = new Map();
  const ollama = { modelDigest: async () => '1'.repeat(64), chatJSON: async (_prompt, options) => {
    if (options.stage === 'strategist') return structuredClone(values[0]);
    if (options.stage === 'analyst') return structuredClone(values[1]);
    if (options.stage === 'devilsAdvocate') {
      if (options.segmentId?.startsWith('challenges-')) {
        segmentCalls.set(options.segmentId, (segmentCalls.get(options.segmentId) ?? 0) + 1);
        if (options.segmentId === 'challenges-02' && segmentCalls.get(options.segmentId) <= 2) {
          const ids = options.schema.properties.challenges.items.properties.strategyId.enum;
          const duplicate = devilsAdvocateChallengeOutput(values[2], [ids[0]]).challenges[0];
          return { challenges: [duplicate, structuredClone(duplicate)] };
        }
      }
      return componentizedWorkflowResponse(options, values[2], values[2], values);
    }
    throw new Error('Stop after the recovered Devil\'s Advocate stage.');
  } };
  const checkpoints = await new ComponentCheckpointStore(store.directory).init();
  const orchestrator = new DecisionOrchestrator({ store, ollama, checkpoints });
  const record = await orchestrator.start({ title: 'Retain successful segments', question: 'Which plan should be tested?' });
  const firstJob = orchestrator.jobs.get(record.id);
  await waitFor(firstJob);
  const firstFailure = await store.getDecision(record.id);
  assert.equal(firstFailure.status, 'failed');
  assert.equal(firstFailure.stages.devilsAdvocate.status, 'failed');
  assert.equal(firstFailure.stages.devilsAdvocate.output, null);
  assert.equal(firstFailure.stages.revision.status, 'waiting');
  assert.equal(firstJob.events.some((event) => event.type === 'stage' && event.stage === 'devilsAdvocate' && event.status === 'completed'), false);
  assert.equal(segmentCalls.get('challenges-01'), 1);
  assert.equal(segmentCalls.get('challenges-02'), 2, 'the failed segment receives initial generation and one semantic repair');

  await orchestrator.retryFailedStage(record.id);
  await waitFor(orchestrator.jobs.get(record.id));
  const recovered = await store.getDecision(record.id);
  assert.equal(recovered.stages.devilsAdvocate.status, 'completed');
  assert.equal(recovered.stages.devilsAdvocate.output.challenges.length, 5);
  assert.equal(recovered.runHistory.length, 1);
  assert.deepEqual(recovered.runHistory[0].stages.strategist.output, firstFailure.stages.strategist.output);
  assert.deepEqual(recovered.runHistory[0].stages.analyst.output, firstFailure.stages.analyst.output);
  assert.equal(segmentCalls.get('challenges-01'), 1, 'the successful first segment is reused after failed-stage retry');
  assert.equal(segmentCalls.get('challenges-02'), 3, 'the failed segment is regenerated on retry');
  assert.equal(segmentCalls.get('challenges-03'), 1);
});

test('Revision assembly rejects missing, duplicated, and unknown strategy IDs and preserves objectives exactly', () => {
  const original = structuredClone(outputs[0]);
  const metadata = revisionMetadataOutput();
  const resolutions = structuredClone(outputs[3].challengeResolutions);
  const validStrategies = structuredClone(outputs[3].strategies);
  const assembled = assembleRevisionOutput(original, validStrategies, metadata, resolutions);
  assert.deepEqual(assembled.objectives, original.objectives);
  assert.deepEqual(assembled.strategies.map((item) => item.id), original.strategies.map((item) => item.id));
  assert.deepEqual(assembled.strategies.map((item) => item.tradeoffs), validStrategies.map((item) => item.tradeoffs));

  assert.throws(() => assembleRevisionOutput(original, validStrategies.slice(0, 1), metadata, resolutions), /exactly one revised strategy/);
  assert.throws(() => assembleRevisionOutput(original, [validStrategies[0], { ...validStrategies[1], id: validStrategies[0].id }], metadata, resolutions), /duplicate strategy IDs/);
  assert.throws(() => assembleRevisionOutput(original, [validStrategies[0], { ...validStrategies[1], id: 'unknown-id' }], metadata, resolutions), /unknown strategy IDs/);
});

test('Revision metadata component schemas retain the complete output constraints', () => {
  const recommendation = revisionRecommendationMetadataSchemaForStrategyIds(['option-a', 'option-b']);
  const evidence = revisionEvidenceMetadataSchema();

  assert.deepEqual(recommendation.properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.deepEqual(recommendation.properties.confidence, outputSchemas.revision.properties.confidence);
  assert.deepEqual(evidence.properties.knownFacts, outputSchemas.revision.properties.knownFacts);
  assert.deepEqual(evidence.properties.assumptions, outputSchemas.revision.properties.assumptions);
  assert.equal(recommendation.additionalProperties, false);
  assert.equal(evidence.additionalProperties, false);
});

test("Devil's Advocate metadata schema bounds compact fields without changing the full output schema", () => {
  const metadata = devilsAdvocateMetadataSchema();
  const original = outputSchemas.devilsAdvocate.properties;

  assert.equal(metadata.properties.blindSpots.maxItems, 3);
  assert.equal(metadata.properties.blindSpots.items.maxLength, 180);
  assert.equal(metadata.properties.alternativeInterpretation.maxLength, 500);
  assert.equal(metadata.properties.assumptionsToTest.maxItems, 3);
  assert.equal(metadata.properties.assumptionsToTest.items.maxLength, 180);

  assert.equal(original.blindSpots.items.maxLength, 1000);
  assert.equal(original.alternativeInterpretation.maxLength, 2000);
  assert.equal(original.assumptionsToTest.items.maxLength, 1000);
});
test('Simulator assembly rejects incomplete or invalid classifications and wrong scenario sets', () => {
  const ids = ['option-a', 'option-b'];
  const scenarios = ['optimistic', 'realistic', 'pessimistic'].map((type) => simulatorScenarioOutput(type));
  const valid = simulatorClassificationOutput();
  assert.deepEqual(assembleSimulatorOutput(ids, valid, scenarios), outputs[4]);

  const invalidClassifications = [
    { ...valid, viableStrategyIds: ['option-a', 'option-a'] },
    { ...valid, viableStrategyIds: ['option-a'], excludedStrategies: [] },
    { ...valid, viableStrategyIds: ['option-a', 'unknown-id'] },
    { ...valid, excludedStrategies: [{ strategyId: 'option-b', reason: 'Too risky.' }] },
  ];
  for (const invalid of invalidClassifications) assert.throws(() => assembleSimulatorOutput(ids, invalid, scenarios), /Simulator component classification failed validation/);

  const missingCoverage = structuredClone(scenarios);
  missingCoverage[1].strategyOutcomes.pop();
  assert.throws(() => assembleSimulatorOutput(ids, valid, missingCoverage), /Simulator component realistic failed validation/);
  const duplicateCoverage = structuredClone(scenarios);
  duplicateCoverage[0].strategyOutcomes[1].strategyId = 'option-a';
  assert.throws(() => assembleSimulatorOutput(ids, valid, duplicateCoverage), /Simulator component optimistic failed validation/);
  const wrongScenarioTypes = structuredClone(scenarios);
  wrongScenarioTypes[2].type = 'realistic';
  assert.throws(() => assembleSimulatorOutput(ids, valid, wrongScenarioTypes), /Simulator component pessimistic failed validation/);
  assert.throws(() => assembleSimulatorOutput(ids, valid, scenarios.slice(0, 2)), /exactly three scenarios/);
});

test('Simulator repairs an uncertainty-based exclusion and covers every revised strategy in each scenario', async (t) => {
  const store = await createStore(t);
  const calls = [];
  const values = structuredClone(outputs);
  const excluded = {
    ...simulatorClassificationOutput(),
    viableStrategyIds: ['option-a'],
    excludedStrategies: [{ strategyId: 'option-b', reason: 'This option has weak evidence and materially higher execution risk.' }],
    strongestOption: 'option-a',
  };
  const ollama = { chatJSON: async (prompt, options) => {
    calls.push({ prompt, ...options });
    if (options.phase === 'simulator-classification-initial') return excluded;
    return outputForStage(options, values);
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Modular Simulator coverage', question: 'Which strategy remains viable?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);

  assert.equal(saved.status, 'completed', saved.error);
  const simulation = saved.stages.simulator.output;
  assert.deepEqual(simulation.viableStrategyIds, ['option-a', 'option-b']);
  assert.deepEqual(simulation.excludedStrategies, []);
  assert.equal(simulation.strongestOption, 'option-a');
  assert.deepEqual(simulation.scenarios.map((item) => item.type), ['optimistic', 'realistic', 'pessimistic']);
  for (const scenario of simulation.scenarios) assert.deepEqual(scenario.strategyOutcomes.map((item) => item.strategyId), ['option-a', 'option-b']);
  assert.equal(validateAgentOutput('simulator', simulation), true);
  const simulatorCalls = calls.filter((call) => call.stage === 'simulator');
  assert.deepEqual(simulatorCalls.map((call) => call.phase), [
    'simulator-classification-initial', 'simulator-classification-semantic-repair', 'simulator-optimistic-initial',
    'simulator-realistic-initial', 'simulator-pessimistic-initial',
  ]);
  assert.deepEqual(simulatorCalls[0].schema.properties.strongestOption.enum, ['option-a', 'option-b']);
  assert.deepEqual(Object.keys(simulatorCalls[0].schema.properties), ['strongestOption', 'fragilityFactors']);
  for (const call of simulatorCalls.slice(2)) {
    assert.deepEqual(call.schema.properties.strategyOutcomes.items.properties.strategyId.enum, ['option-a', 'option-b']);
    assert.equal(call.schema.properties.strategyOutcomes.minItems, 2);
    assert.equal(call.schema.properties.strategyOutcomes.maxItems, 2);
  }
  assert.ok(simulatorCalls.every((call) => call.numPredict < 1250));
  assert.equal(saved.report.scenarioAnalysis.scenarios.length, 3);
});

test('invalid Simulator components are repaired then rejected without persisting a partial stage', async (t) => {
  const scenarios = [
    {
      name: 'duplicate classification',
      phase: 'simulator-classification',
      invalid: () => ({ ...simulatorClassificationOutput(), viableStrategyIds: ['option-a', 'option-a'] }),
      expected: /viableStrategyIds is not an allowed field/,
      laterPhases: ['simulator-optimistic-initial'],
    },
    {
      name: 'unknown strategy outcome',
      phase: 'simulator-optimistic',
      invalid: () => ({ ...simulatorScenarioOutput('optimistic'), strategyOutcomes: [
        { ...simulatorScenarioOutput('optimistic').strategyOutcomes[0], strategyId: 'unknown-id' },
        simulatorScenarioOutput('optimistic').strategyOutcomes[1],
      ] }),
      expected: /strategyId must be one of: option-a, option-b/,
      laterPhases: ['simulator-realistic-initial', 'simulator-pessimistic-initial'],
    },
  ];
  for (const scenario of scenarios) {
    const store = await createStore(t);
    const phases = [];
    const ollama = { chatJSON: async (_prompt, options) => {
      phases.push(options.phase);
      if (options.stage === 'simulator' && options.phase.startsWith(scenario.phase)) return scenario.invalid();
      return outputForStage(options);
    } };
    const orchestrator = new DecisionOrchestrator({ store, ollama });
    const record = await orchestrator.start({ title: `Reject ${scenario.name}`, question: 'Which plan can succeed?' });
    await waitFor(orchestrator.jobs.get(record.id));
    const saved = await store.getDecision(record.id);

    assert.equal(saved.status, 'failed');
    assert.equal(saved.stages.simulator.status, 'failed');
    assert.equal(saved.stages.simulator.output, null);
    assert.equal(saved.stages.judge.status, 'waiting');
    assert.ok(phases.includes(`${scenario.phase}-semantic-repair`));
    assert.ok(scenario.laterPhases.every((phase) => !phases.includes(phase)));
    assert.match(saved.error, scenario.expected);
  }
});

test('missing lists stay local and diagnostic logs never include private model evidence', async (t) => {
  const store = await createStore(t);
  const telemetry = await new InferenceTelemetryStore(store.directory).init();
  const warn = console.warn;
  const logs = [];
  console.warn = (label, data) => { if (label === '[forkcast-simulator-validation]') logs.push(data); };
  t.after(() => { console.warn = warn; });
  const phases = [];
  const runner = new DecisionOrchestrator({ store, telemetry, ollama: { chatJSON: async (_, options) => {
    phases.push(options.phase);
    if (options.phase.includes('strategy-row-')) return { strategyId: 'option-a', assumptions: ['unknown'], risks: ['unknown'] };
    const value = outputForStage(options);
    if (options.phase === 'simulator-realistic-initial') {
      delete value.strategyOutcomes[0].assumptions;
      value.strategyOutcomes[0].risks = [];
      value.strategyOutcomes[0].consequences = ['PRIVATE-CLAIM'];
      value.consequences = ['PRIVATE-FORECAST'];
    }
    return value;
  } } });
  const record = await runner.start({ title: 'Lists', question: 'PRIVATE-DECISION' });
  await waitFor(runner.jobs.get(record.id));
  await telemetry.flush();
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.deepEqual(phases.filter((p) => p.includes('realistic')), ['simulator-realistic-initial', 'simulator-realistic-strategy-row-1-semantic-repair']);
  assert.deepEqual(saved.report.scenarioAnalysis.scenarios[1].strategyOutcomes[0].consequences, ['PRIVATE-CLAIM']);
  assert.ok(logs.length);
  assert.doesNotMatch(logs.join('') + await fs.readFile(telemetry.file, 'utf8'), /PRIVATE-/);
});

test('disputed reserves cannot be restored by matching one claim to a ledger', async (t) => {
  const store = await createStore(t);
  const phases = [];
  const runner = new DecisionOrchestrator({ store, ollama: { chatJSON: async (_, options) => {
    phases.push(options.phase);
    const result = outputForStage(options);
    if (options.phase === 'simulator-realistic-initial') {
      const row = result.strategyOutcomes[0];
      const basis = 'Assumes clients settle two invoices before the review.';
      row.projections = [15000, 8000].map((value) => ({ metric: 'cash_reserve', value, month: 6, unit: 'INR', basis }));
      row.cashFlows = [{ month: 6, unit: 'INR', cashReceipts: 8000, additionalExpenses: 0, fundingReceived: 0, debtProceeds: 0, debtRepayments: 0, basis }];
    }
    return result;
  } } });
  const record = await runner.start({ title: 'Reserve check', question: 'Can we afford a launch?',
    context: 'Starting capital: INR 10,000. Monthly fixed expenses: INR 500.',
    measures: { requirements: [{ id: 'reserve', label: 'Cash reserve', kind: 'hard', metric: 'cash_reserve', unit: 'INR', operator: '>=', month: 6, value: 12000 }] } });
  await waitFor(runner.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.deepEqual(phases.filter((p) => p.includes('realistic')), ['simulator-realistic-initial']);
  const row = saved.report.scenarioAnalysis.scenarios[1].strategyOutcomes[0];
  assert.ok(row.evidenceGaps.includes('cash'));
  assert.deepEqual(row.projections, []);
  assert.equal(row.cashFlows, undefined);
  assert.equal(saved.assessment.strategies[0].scenarios[1].checks[0].status, 'unknown');
  assert.equal(saved.report.requirementTargets[0].status, 'unknown');
  assert.equal(saved.report.confidence.level, 'unavailable');
});

test('Run 6 isolates repeated outcomes, foreign assumptions and conflicting estimates without regenerating the overview', async (t) => {
  const store = await createStore(t);
  const values = adaptiveScenarioFixture();
  const [, prior, scenario] = values[4].scenarios;
  scenario.outcome = prior.outcome;
  scenario.consequences = ['The ending cash reserve is INR 999,999 at month six.'];
  const estimate = { metric: 'monthly_revenue', unit: 'INR', month: 6, value: 30000, basis: 'Assumes three recurring customers renew their subscriptions.' };
  const delivery = { metric: 'delivery', unit: 'days', month: 1, value: 7, basis: 'Assumes delivery within seven working days.' };
  for (const [index, row] of scenario.strategyOutcomes.entries()) {
    row.outcome = prior.strategyOutcomes.find((item) => item.strategyId === row.strategyId).outcome;
    if (!index) row.assumptions = ['Consulting contracts expire before renewal.'];
    else row.projections = [estimate, { ...estimate, value: 10000 }, delivery];
  }
  const phases = [];
  const runner = new DecisionOrchestrator({ store, ollama: { chatJSON: async (_, options) => {
    phases.push(options.phase);
    if (options.phase.includes('strategy-row-')) return { strategyId: 'option-c', assumptions: ['Partners delay distribution.'] };
    return outputForStage(options, values);
  } } });
  const record = await runner.start({ title: 'Compare options', question: 'How should we launch?',
    measures: { requirements: [{ id: 'sales', label: 'Sales', kind: 'hard', metric: 'monthly_revenue', unit: 'INR', operator: '>=', value: 20000, month: 6 }] } });
  await waitFor(runner.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.deepEqual(phases.filter((p) => p.includes('pessimistic')), ['simulator-pessimistic-initial', 'simulator-pessimistic-strategy-row-1-semantic-repair']);
  const result = saved.report.scenarioAnalysis.scenarios[2];
  assert.match(result.outcome, /0 of 3/);
  assert.deepEqual(result.consequences, []);
  assert.deepEqual(result.strategyOutcomes[0].assumptions, ['Partners delay distribution.']);
  for (const row of result.strategyOutcomes) {
    assert.ok(row.evidenceGaps.includes('repeated-outcome'));
    if (row.strategyId !== 'option-c') assert.deepEqual(row.projections, [delivery]);
  }
  assert.ok(saved.assessment.strategies.every((s) => s.scenarios[2].checks[0].status === 'unknown'));
  assert.equal(saved.assessment.recommendation.status, 'conditional');
  assert.equal(saved.report.confidence.level, 'unavailable');
  assert.match(reportMarkdown(saved), /No distinct outcome/);
  assert.doesNotMatch(reportMarkdown(saved), /999,999|undefined/);
  assert.deepEqual(decisionIntegrityIssues(saved), []);
});

test('Simulator resumes accepted checkpoints across restart and never crosses model, research, config, or rerun boundaries', async (t) => {
  for (const change of ['none', 'model', 'unknown identity', 'research', 'configuration', 'dependency', 'corruption', 'rerun', 'cancelled']) {
    await t.test(change, async (t) => {
      const originalStore = await createStore(t);
      const metrics = await new InferenceTelemetryStore(originalStore.directory).init();
      const checkpoints = await new ComponentCheckpointStore(originalStore.directory).init();
      const phases = [];
      let digest = 'a'.repeat(64);
      let researchNote = 'Initial research metadata.';
      let first = true;
      let orchestrator;
      const research = { search: async () => ({ status: 'unavailable', note: researchNote, sources: [], retrievedAt: new Date().toISOString() }) };
      const ollama = {
        modelDigest: async () => digest,
        chatJSON: async (_prompt, options) => {
          phases.push(options.phase);
          if (first && options.phase === 'simulator-pessimistic-initial') {
            if (change === 'cancelled') await orchestrator.cancel(orchestrator.jobs.keys().next().value);
            throw new OllamaError('Mock component interruption', 'OLLAMA_TIMEOUT', 504);
          }
          return outputForStage(options);
        },
      };
      const input = { title: 'Resume a segmented analysis', question: 'Which plan fits the decision?' };
      orchestrator = new DecisionOrchestrator({ store: originalStore, checkpoints, telemetry: metrics, ollama, research });
      const record = await orchestrator.start(input);
      await waitFor(orchestrator.jobs.get(record.id));
      await metrics.flush();
      const original = await originalStore.getDecision(record.id);
      assert.equal(original.status, change === 'cancelled' ? 'cancelled' : 'failed');
      assert.equal(original.stages.simulator.output, null);
      assert.equal(JSON.parse(await fs.readFile(checkpoints.file, 'utf8')).entries.length, 3);
      if (change === 'model') digest = 'b'.repeat(64);
      if (change === 'unknown identity') digest = null;
      if (change === 'research') researchNote = 'Different research metadata.';
      if (change === 'configuration') await originalStore.updateSettings({ timeoutMs: 120_000 });
      if (change === 'dependency') {
        const stages = structuredClone(original.stages);
        stages.revision.output.strategies[0].description += ' Add a separate handoff review.';
        await originalStore.updateDecision(record.id, { stages });
      }
      if (change === 'corruption') await fs.writeFile(checkpoints.file, '{corrupt fixture');
      if (change === 'none') await originalStore.updateDecision(record.id, { status: 'running' });

      const store = await testStore(originalStore.directory).init();
      const expectedRevision = (await store.getDecision(record.id)).stages.revision;
      const reopened = await new ComponentCheckpointStore(store.directory).init();
      orchestrator = new DecisionOrchestrator({ store, checkpoints: reopened, telemetry: metrics, ollama, research });
      first = false;
      phases.length = 0;
      if (change === 'rerun') await orchestrator.rerun(record.id, input);
      else await orchestrator.retryFailedStage(record.id);
      await waitFor(orchestrator.jobs.get(record.id));
      await metrics.flush();

      const finished = await store.getDecision(record.id);
      assert.equal(finished.status, 'completed', finished.error);
      if (change !== 'corruption') assert.equal(JSON.parse(await fs.readFile(checkpoints.file, 'utf8')).entries.length, 0);
      const simulator = phases.filter((phase) => phase.startsWith('simulator-'));
      const reused = change === 'none' || change === 'cancelled';
      assert.deepEqual(simulator, reused ? ['simulator-pessimistic-initial'] : [
        'simulator-classification-initial', 'simulator-optimistic-initial', 'simulator-realistic-initial', 'simulator-pessimistic-initial',
      ]);
      assert.deepEqual(finished.stages.simulator.output.scenarios.map((item) => item.type), ['optimistic', 'realistic', 'pessimistic']);
      if (change !== 'rerun') assert.deepEqual(finished.stages.revision, expectedRevision);
      else assert.notEqual(finished.checkpointLineage, original.checkpointLineage);
      const run = metrics.forDecision(record.id).at(-1);
      assert.equal(run.checkpointHits, reused ? 3 : 0);
      assert.equal(run.avoidedProviderRequestsLowerBound, reused ? 3 : 0);
      if (['model', 'research', 'configuration', 'dependency'].includes(change)) assert.equal(run.checkpointInvalidations, 3);
    });
  }
});

test('Simulator repairs multiple fields in one strategy row and preserves valid siblings', async (t) => {
  const store = await createStore(t);
  const metrics = await new InferenceTelemetryStore(store.directory).init();
  const values = structuredClone(outputs);
  values[3].strategies[1].activities = ['consulting contracts'];
  const value = values[4].scenarios[2];
  value.strategyOutcomes[0].earlyWarnings = ['Consulting contracts could stop paying for this pilot.'];
  value.strategyOutcomes[0].outcome = 'The team does some things.';
  const replacement = 'Review milestones start to slip.';
  const repairedOutcome = 'Client commitments slip.';
  const ollama = { chatJSON: async (_prompt, options) => {
    if (options.phase === 'simulator-pessimistic-strategy-row-1-semantic-repair') {
      assert.deepEqual(options.schema.required.sort(), ['earlyWarnings', 'outcome', 'strategyId']);
      assert.match(_prompt, /retainedFields/);
      assert.doesNotMatch(_prompt, /The team does some things/);
      return { strategyId: 'option-a', earlyWarnings: [replacement], outcome: repairedOutcome };
    }
    return outputForStage(options, values);
  } };
  const run = new DecisionOrchestrator({ store, ollama, telemetry: metrics });
  const record = await run.start({ title: 'Scoped scenario warning', question: 'Which approach has fewer handoff risks?' });
  await waitFor(run.jobs.get(record.id));
  await metrics.flush();
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  const expected = structuredClone(value);
  expected.strategyOutcomes[0].earlyWarnings = [replacement];
  expected.strategyOutcomes[0].outcome = repairedOutcome;
  assert.deepEqual(saved.report.scenarioAnalysis.scenarios[2].strategyOutcomes, expected.strategyOutcomes);
  const simulator = metrics.forDecision(record.id)[0].stages.find(({ stage }) => stage === 'simulator');
  assert.equal(simulator.components.at(-1).repairType, 'strategy-rows');
  assert.deepEqual(simulator.components.at(-1).validationIssues.initial, ['outcome-detail', 'foreign-activity']);
  assert.match(reportMarkdown(saved), /Risk · Feedback may arrive too late/);
});

test('all scenarios can finish without a winner when no strategy has usable outcome evidence', async (t) => {
  const store = await createStore(t);
  const phases = [];
  const runner = new DecisionOrchestrator({ store, ollama: { chatJSON: async (_, options) => {
    phases.push(options.phase);
    if (options.phase.includes('strategy-row-')) return { strategyId: options.schema.properties.strategyId.enum[0], outcome: 'Unknown' };
    const value = outputForStage(options);
    for (const row of value.strategyOutcomes ?? []) row.outcome = 'Unknown';
    return value;
  } } });
  const record = await runner.start({ title: 'Evidence check', question: 'Which approach works?' });
  await waitFor(runner.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.equal(phases.filter((p) => p.includes('strategy-row-')).length, 6);
  assert.ok(!phases.some((p) => p.startsWith('judge-')));
  assert.equal(saved.assessment.scenarioGaps.length, 6);
  assert.equal(saved.assessment.recommendation.status, 'insufficient');
  assert.equal(saved.report.recommendedStrategyId, undefined);
  assert.equal(saved.report.confidence.level, 'unavailable');
  assert.match(reportMarkdown(saved), /No strategy selected/);
  assert.doesNotMatch(reportMarkdown(saved), /undefined|NaN/);
  assert.deepEqual(decisionIntegrityIssues(saved), []);
  assert.deepEqual((await (await testStore(store.directory).init()).getDecision(record.id)).report, saved.report);
});

function adaptiveScenarioFixture() {
  const values = structuredClone(outputs);
  const strategy = {
    id: 'option-c', title: 'License the prototype', description: 'Sign a distribution agreement with a partner.',
    rationale: 'An established network can reach more buyers.', activities: ['distribution agreement'], tradeoffs: ['Less direct control'],
  };
  for (const value of [values[0], values[3]]) value.strategies = [...value.strategies, strategy];
  values[3].strategies[1].activities = ['consulting contracts'];
  values[1].evaluations.push({ ...values[1].evaluations[1], strategyId: strategy.id, score: 60 });
  values[2].challenges.push({ ...values[2].challenges[1], strategyId: strategy.id });
  values[3].challengeResolutions.push({ ...values[3].challengeResolutions[1], challengeId: 'challenge-03' });
  values[4].viableStrategyIds.push(strategy.id);
  for (const scenario of values[4].scenarios) {
    scenario.strategyOutcomes = [...scenario.strategyOutcomes, { ...scenario.strategyOutcomes[1], strategyId: strategy.id }].reverse();
  }
  values[5].alternatives.push({ strategyId: strategy.id, whyNot: 'The plan depends on an external partner commitment.' });
  return values;
}

test('adaptive Simulator recovery preserves validated evidence and stays bounded', async (t) => {
  const target = { metric: 'cash_reserve', unit: 'INR', month: 6, value: 200_000, basis: 'Minimum cash reserve requirement' };
  const supported = { metric: 'monthly_revenue', unit: 'INR', month: 6, value: 30_000, basis: 'Assumes three recurring customers renew their subscriptions.' };
  const repairedOutcomes = {
    'option-a': 'Clients sign contracts.',
    'option-b': 'Consulting clients renew their contracts.',
    'option-c': 'Partners sign distribution agreements.',
  };
  for (const scenario of ['clean', 'all three invalid', 'mixed', 'targets only', 'wrong ID', 'foreign activity', 'cross-row ranking', 'numerical repair']) {
    await t.test(scenario, async (t) => {
      const store = await createStore(t);
      const telemetry = await new InferenceTelemetryStore(store.directory).init();
      const checkpoints = await new ComponentCheckpointStore(store.directory).init();
      const values = adaptiveScenarioFixture();
      const [initial] = values[4].scenarios;
      const invalidRows = scenario === 'clean' ? [] : initial.strategyOutcomes.filter(({ strategyId }) =>
        scenario === 'all three invalid' || strategyId !== 'option-b');
      for (const row of invalidRows) {
        if (scenario !== 'targets only') row.outcome = 'The team does some things.';
        if (row.strategyId === 'option-c' || row.strategyId === 'option-a') row.projections = [target];
        if (row.strategyId === 'option-c') row.projections.push(supported);
        if (scenario === 'mixed' && row.strategyId === 'option-a') {
          row.assumptions = ['Late renewals leave cash reserves of INR 180,000 at month six.'];
        }
      }
      const calls = [];
      const ollama = { modelDigest: async () => 'a'.repeat(64), chatJSON: async (prompt, options) => {
        const { phase, schema, numPredict } = options;
        const event = { phase, startedAt: new Date().toISOString(), attemptNumber: 1, model: 'qwen3:4b' };
        options.onRequestStart?.(event);
        options.onTelemetry?.({ ...event, requestDurationMs: 1, done_reason: 'stop' });
        if (!phase.startsWith('simulator-optimistic-')) return outputForStage(options, values);
        const strategyId = schema.properties.strategyId?.enum[0];
        calls.push({ phase, prompt, strategyId, numPredict });
        if (!strategyId) return structuredClone(initial);
        assert.ok(prompt.includes('Customers renew, so the pilot expands.'));
        assert.ok(!prompt.includes(target.basis));
        assert.ok(!prompt.includes('The team does some things.'));
        assert.ok(!prompt.includes('180,000'));
        assert.equal(schema.additionalProperties, false);
        assert.equal(schema.properties.projections, undefined);
        assert.equal(schema.properties.cashFlows, undefined);
        const patch = { strategyId, outcome: repairedOutcomes[strategyId] };
        if (schema.properties.assumptions) patch.assumptions = ['The ending cash reserve is unknown.'];
        if (strategyId === 'option-c') {
          if (scenario === 'wrong ID') patch.strategyId = 'option-a';
          if (scenario === 'foreign activity') patch.outcome = 'Consulting clients cancel contracts.';
          if (scenario === 'cross-row ranking') patch.outcome = 'Partners sign contracts, producing the highest monthly revenue.';
          if (scenario === 'numerical repair') patch.outcome = 'Partners sign contracts, yielding INR 30,000 in monthly revenue at month six.';
        }
        return patch;
      } };
      const orchestrator = new DecisionOrchestrator({ store, checkpoints, telemetry, ollama });
      const record = await orchestrator.start({ title: 'Simulate a product transition', question: 'Which approach can sustain operations?',
        measures: { requirements: [{ id: 'reserve', label: 'Ending cash reserve', kind: 'hard',
          metric: 'cash_reserve', unit: 'INR', operator: '>=', month: 6, value: target.value }] },
      });
      await waitFor(orchestrator.jobs.get(record.id));
      await telemetry.flush();
      const saved = await store.getDecision(record.id);
      assert.equal(saved.stages.revision.status, 'completed', saved.error);
      const reopened = await new InferenceTelemetryStore(store.directory).init();
      const optimistic = reopened.forDecision(record.id)[0].stages.find(({ stage }) => stage === 'simulator').components[1];
      const failed = scenario === 'wrong ID';
      assert.equal(saved.status, failed ? 'failed' : 'completed', saved.error);
      assert.equal(optimistic.providerRequestCount, calls.length);
      const focused = calls.slice(1);
      const affected = invalidRows.map(({ strategyId }) => strategyId);
      const stopsOnFirst = failed;
      assert.deepEqual(focused.map(({ strategyId }) => strategyId),
        scenario === 'targets only' ? [] : stopsOnFirst ? affected.slice(0, 1) : affected);
      assert.ok(focused.every(({ prompt, numPredict }) => prompt.length < calls[0].prompt.length && numPredict < calls[0].numPredict));
      t.diagnostic(`optimistic requests: ${calls.length}; prompt characters: ${calls.map(({ prompt }) => prompt.length).join(' + ')}`);
      if (scenario === 'clean') {
        assert.equal(optimistic.repairType, null);
        assert.deepEqual(saved.stages.simulator.output.scenarios[0].strategyOutcomes, initial.strategyOutcomes);
        return;
      }
      assert.equal(optimistic.repairType, 'strategy-rows');
      assert.equal(optimistic.repairOutcome, failed ? 'failed' : 'partial');
      assert.deepEqual(optimistic.validationIssues.initial, scenario === 'targets only' ? ['measurement'] : ['outcome-detail', 'measurement']);
      assert.equal(optimistic.strategyRecovery.affectedStrategies, affected.length);
      assert.equal(optimistic.strategyRecovery.providerRequestCount, focused.length);
      if (failed) {
        assert.equal(saved.stages.simulator.output, null);
        assert.deepEqual(optimistic.validationIssues['semantic-repair'], [{
          'wrong ID': 'structure', 'foreign activity': 'foreign-activity',
          'cross-row ranking': 'unsupported-ranking', 'numerical repair': 'measurement',
        }[scenario]]);
        assert.equal(JSON.parse(await fs.readFile(checkpoints.file, 'utf8')).entries.length, 1);
        return;
      }
      if (['foreign activity', 'numerical repair', 'cross-row ranking'].includes(scenario)) {
        assert.deepEqual(optimistic.validationIssues['semantic-repair'], [scenario === 'foreign activity' ? 'foreign-activity' : scenario === 'cross-row ranking' ? 'unsupported-ranking' : 'measurement']);
        const row = saved.stages.simulator.output.scenarios[0].strategyOutcomes[0];
        assert.equal(row.outcome, undefined);
        assert.deepEqual(row.projections, [supported]);
        assert.ok(row.evidenceGaps.includes('outcome'));
        assert.equal(saved.report.confidence.level, 'unavailable');
        assert.equal(saved.assessment.recommendation.status, 'conditional');
        return;
      }
      const expected = { ...initial, strategyOutcomes: initial.strategyOutcomes.map((row) => {
        if (!affected.includes(row.strategyId)) return row;
        return { ...row, ...(scenario !== 'targets only' ? { outcome: repairedOutcomes[row.strategyId] } : {}),
          ...(row.projections ? { projections: row.strategyId === 'option-c' ? [supported] : [] } : {}),
          ...(scenario === 'mixed' && row.strategyId === 'option-a' ? { assumptions: ['unknown'] } : {}),
        };
      }) };
      assert.deepEqual(saved.stages.simulator.output.scenarios[0].strategyOutcomes.map(({ evidenceGaps, ...row }) => row), expected.strategyOutcomes);
      const reserveCheck = saved.assessment.strategies.find(({ strategyId }) => strategyId === 'option-a').scenarios
        .find(({ type }) => type === 'optimistic').checks.find(({ requirementId }) => requirementId === 'reserve');
      assert.equal(reserveCheck.status, 'unknown');
      assert.ok(!JSON.stringify(reopened.forDecision(record.id)).includes(target.basis));
    });
  }
});

test('adaptive Simulator checkpoints survive a restart and reject changed evidence or model identity', async (t) => {
  let store = await createStore(t);
  const values = adaptiveScenarioFixture();
  const [initial] = values[4].scenarios;
  const [first, second] = initial.strategyOutcomes;
  for (const row of [first, second]) row.outcome = 'The team does some things.';
  let digest = 'a'.repeat(64);
  let succeed = false;
  const attempts = [];
  const ollama = { modelDigest: async () => digest, chatJSON: async (_prompt, options) => {
    if (options.phase.includes('strategy-row-')) {
      const strategyId = options.schema.properties.strategyId.enum[0];
      attempts.push(strategyId);
      if (strategyId === second.strategyId && !succeed) throw new OllamaError('Mock interruption', 'OLLAMA_TIMEOUT', 504);
      const outcome = strategyId === first.strategyId ? 'Partners renew commitments.' : 'Clients sign contracts.';
      return { strategyId, outcome };
    }
    return outputForStage(options, values);
  } };
  let decisionId;
  for (const run of ['initial', 'restart', 'evidence', 'model']) {
    if (run === 'evidence') first.earlyWarnings = ['The partner postpones its next review.'];
    if (run === 'model') {
      digest = 'b'.repeat(64);
      succeed = true;
    }
    attempts.length = 0;
    store = await testStore(store.directory).init();
    const checkpoints = await new ComponentCheckpointStore(store.directory).init();
    const telemetry = await new InferenceTelemetryStore(store.directory).init();
    const orchestrator = new DecisionOrchestrator({ store, checkpoints, telemetry, ollama });
    const record = run === 'initial' ? await orchestrator.start({ title: 'Resume after row failure', question: 'Which rollout is viable?' })
      : await orchestrator.retryFailedStage(decisionId);
    decisionId = record.id;
    await waitFor(orchestrator.jobs.get(decisionId));
    await telemetry.flush();
    const saved = await store.getDecision(decisionId);
    assert.equal(saved.stages.revision.status, 'completed', saved.error);
    assert.equal(saved.status, succeed ? 'completed' : 'failed', saved.error);
    assert.deepEqual(attempts, run === 'restart' ? [second.strategyId] : [first.strategyId, second.strategyId]);
    const optimistic = telemetry.forDecision(decisionId).at(-1).stages.find(({ stage }) => stage === 'simulator').components[1];
    assert.equal(optimistic.strategyRecovery.checkpoints.hit, run === 'restart' ? 1 : 0);
    assert.equal(optimistic.strategyRecovery.checkpoints.invalidated, ['evidence', 'model'].includes(run) ? 1 : 0);
    const { entries } = JSON.parse(await fs.readFile(checkpoints.file, 'utf8'));
    assert.ok(!JSON.stringify(entries).includes(second.outcome));
    assert.equal(entries.length, succeed ? 0 : 2);
  }
});

test('Run 5 categories route by field and ID, including overview and foreign financial evidence', async (t) => {
  for (const source of ['overview', 'projections', 'cashFlows', 'risks']) {
    await t.test(source, async (t) => {
      const store = await createStore(t);
      const telemetry = await new InferenceTelemetryStore(store.directory).init();
      const values = adaptiveScenarioFixture();
      const [initial] = values[4].scenarios;
      const [first, , last] = initial.strategyOutcomes;
      const foreign = 'Consulting contracts expire before the next renewal.';
      if (source === 'overview') initial.outcome = 'Optimistic scenario';
      else last.outcome = 'The team does some things.';
      if (source === 'projections') first.projections = [{
        metric: 'monthly_revenue', unit: 'INR', value: 5000, month: 6, basis: 'Assuming consulting contracts renew on schedule.',
      }];
      else if (source === 'cashFlows') first.cashFlows = [{ unit: 'INR', month: 6, cashReceipts: 400, basis: foreign }];
      else first.risks = [foreign];
      const requests = [];
      const ollama = { chatJSON: async (prompt, options) => {
        if (!options.phase.startsWith('simulator-optimistic-')) return outputForStage(options, values);
        requests.push(options.phase);
        if (requests.length === 1) return structuredClone(initial);
        const strategyId = options.schema.properties.strategyId.enum[0];
        assert.doesNotMatch(prompt, /The team does some things|Consulting contracts expire/);
        return strategyId === first.strategyId
          ? { strategyId, risks: ['The distributor could delay the rollout.'] }
          : { strategyId, outcome: 'Orders rebound.' };
      } };
      const orchestrator = new DecisionOrchestrator({ store, telemetry, ollama });
      const record = await orchestrator.start({ title: 'Review adoption risk', question: 'Which strategy should we test?',
        context: 'Starting capital: INR 10,000. Monthly fixed expenses: INR 500.' });
      await waitFor(orchestrator.jobs.get(record.id));
      await telemetry.flush();
      const saved = await store.getDecision(record.id);
      assert.equal(saved.status, 'completed', saved.error);
      const component = telemetry.forDecision(record.id)[0].stages.find(({ stage }) => stage === 'simulator').components[1];
      assert.equal(component.repairType, 'strategy-rows');
      assert.deepEqual(component.validationIssues.initial, source === 'overview' ? ['foreign-activity'] : ['outcome-detail', 'foreign-activity']);
      assert.deepEqual(component.validationFields.initial, [
        ...(source === 'overview' ? [] : ['output.strategyOutcomes[2].outcome']),
        `output.strategyOutcomes[0].${source === 'overview' ? 'risks' : source}`,
      ]);
      assert.equal(requests.length, source === 'risks' ? 3 : 2);
      assert.equal(component.repairOutcome, ['overview', 'risks'].includes(source) ? 'succeeded' : 'partial');
      const scenario = saved.report.scenarioAnalysis.scenarios[0];
      assert.deepEqual(scenario.strategyOutcomes[1], initial.strategyOutcomes[1]);
      if (source === 'overview') assert.match(scenario.outcome, /3 of 3/);
      if (source === 'cashFlows' || source === 'projections') {
        assert.equal(scenario.strategyOutcomes[0].outcome, first.outcome);
        assert.ok(scenario.strategyOutcomes[0].evidenceGaps.includes('measurement'));
        assert.deepEqual(saved.assessment.strategies.find((item) => item.strategyId === first.strategyId).scenarios[0].estimates, []);
      }
    });
  }
});

test('an exhausted realistic outcome stays unavailable across Judge, persistence, export and integrity checks', async (t) => {
  const store = await createStore(t);
  const telemetry = await new InferenceTelemetryStore(store.directory).init();
  const values = structuredClone(outputs);
  const estimate = { metric: 'delivery', unit: 'days', value: 7, month: 1, basis: 'Assumes the team delivers within seven working days.' };
  values[3].strategies[0].projections = [estimate];
  const realistic = values[4].scenarios[1];
  delete realistic.strategyOutcomes[0].outcome;
  realistic.strategyOutcomes[0].projections = [estimate, { ...estimate, value: 12 }];
  const phases = [];
  const ollama = { chatJSON: async (prompt, options) => {
    phases.push(options.phase);
    if (options.phase.includes('strategy-row-')) {
      assert.deepEqual(options.schema.properties.strategyId.enum, ['option-a']);
      return { strategyId: 'option-a', outcome: 'TBD' };
    }
    if (options.phase === 'judge-selection-initial') assert.match(prompt, /comparison is incomplete/);
    if (options.phase === 'judge-alternatives-initial') {
      return { alternatives: [{ strategyId: 'option-b', whyNot: 'All three scenarios support the selected path.' }] };
    }
    return outputForStage(options, values);
  } };
  const orchestrator = new DecisionOrchestrator({ store, telemetry, ollama });
  const record = await orchestrator.start({ title: 'Test delivery evidence', question: 'Can the team deliver on time?',
    measures: { requirements: [{ id: 'delivery_limit', label: 'Delivery deadline', kind: 'hard', metric: 'delivery',
      unit: 'days', operator: '<=', value: 10, month: 1 }] },
  });
  await waitFor(orchestrator.jobs.get(record.id));
  await telemetry.flush();
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.equal(phases.filter((phase) => phase.includes('strategy-row-')).length, 1);
  assert.ok(!phases.includes('judge-alternatives-semantic-repair'));
  assert.match(saved.report.alternatives[0].whyNot, /unavailable after validation/);
  assert.ok(!phases.some((phase) => /^judge-(summary|confidence-reasons)-/.test(phase)));
  const [missing, preserved] = saved.report.scenarioAnalysis.scenarios[1].strategyOutcomes;
  assert.equal(missing.outcome, undefined);
  assert.deepEqual(missing.projections, []);
  assert.deepEqual(preserved, realistic.strategyOutcomes[1]);
  assert.equal(saved.assessment.strategies[0].checks[0].status, 'satisfied');
  assert.equal(saved.assessment.strategies[0].scenarios[1].checks[0].status, 'unknown');
  assert.equal(saved.report.requirementTargets[0].status, 'unknown');
  assert.equal(saved.report.requirementTargets[0].assessedValue, undefined);
  assert.equal(saved.report.confidence.level, 'unavailable');
  assert.equal(saved.report.confidence.score, undefined);
  assert.equal(saved.assessment.recommendation.status, 'conditional');
  assert.deepEqual(saved.assessment.scenarioGaps, [{ type: 'realistic', strategyId: 'option-a', fields: ['measurement', 'outcome'] }]);
  assert.match(executionStageLabel(saved.stages.simulator), /partial/);
  assert.match(scenarioText(missing), /unavailable/);
  assert.match(reportMarkdown(saved), /Partial scenario evidence/);
  assert.match(reportMarkdown(saved), /evidence rating: withheld/);
  assert.doesNotMatch(reportMarkdown(saved), /NaN|undefined|TBD|All three scenarios support/);
  assert.deepEqual(decisionIntegrityIssues(saved), []);
  const reopened = await testStore(store.directory).init();
  assert.deepEqual((await reopened.getDecision(saved.id)).report, saved.report);
  for (const change of ['rating', 'recommendation', 'assessment', 'projection', 'coverage']) {
    const altered = structuredClone(saved);
    const row = altered.stages.simulator.output.scenarios[1].strategyOutcomes[0];
    if (change === 'projection') row.projections = [estimate];
    if (change === 'coverage') row.strategyId = 'option-b';
    if (change === 'rating') altered.stages.judge.output.confidence = outputs[5].confidence;
    if (change === 'recommendation') altered.stages.judge.output.recommendation = 'Proceed immediately.';
    if (change === 'assessment') altered.assessment.recommendation.status = 'ready';
    altered.report.scenarioAnalysis = structuredClone(altered.stages.simulator.output);
    Object.assign(altered.report, altered.stages.judge.output);
    assert.equal(isValidStore({ ...reopened.data, decisions: [altered] }), false, change);
  }
});

test('an exhausted full repair can only quarantine narrative gaps after identity and structure pass', async (t) => {
  const store = await createStore(t);
  const initial = simulatorScenarioOutput('optimistic');
  initial.strategyOutcomes[1].strategyId = 'option-a';
  const corrected = simulatorScenarioOutput('optimistic');
  corrected.strategyOutcomes[1].outcome = 'Unknown';
  const phases = [];
  const ollama = { chatJSON: async (_prompt, options) => {
    phases.push(options.phase);
    if (options.phase === 'simulator-optimistic-initial') return initial;
    if (options.phase === 'simulator-optimistic-semantic-repair') return corrected;
    return outputForStage(options);
  } };
  const runner = new DecisionOrchestrator({ store, ollama });
  const record = await runner.start({ title: 'Retry an ambiguous row', question: 'Which transition is more resilient?' });
  await waitFor(runner.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.deepEqual(phases.filter((phase) => phase.includes('optimistic')),
    ['simulator-optimistic-initial', 'simulator-optimistic-semantic-repair']);
  const rows = saved.report.scenarioAnalysis.scenarios[0].strategyOutcomes;
  assert.deepEqual(rows[0], corrected.strategyOutcomes[0]);
  assert.deepEqual(rows[1].evidenceGaps, ['outcome']);
  assert.equal(rows[1].outcome, undefined);
  assert.deepEqual(rows[1].assumptions, corrected.strategyOutcomes[1].assumptions);
  assert.equal(saved.report.confidence.level, 'unavailable');
  assert.equal(saved.assessment.recommendation.status, 'conditional');
});

test('a version 2 scenario report keeps its original wording and evidence rating on reload', async (t) => {
  const store = await createStore(t);
  const runner = new DecisionOrchestrator({ store, ollama: { chatJSON: async (_prompt, options) => outputForStage(options) } });
  const record = await runner.start({ title: 'Historical scenario wording', question: 'Which path should we test?' });
  await waitFor(runner.jobs.get(record.id));
  const historical = await store.getDecision(record.id);
  assert.equal(historical.status, 'completed', historical.error);
  historical.scenarioValidationVersion = 2;
  historical.stages.simulator.output.scenarios[0].strategyOutcomes[0].outcome = 'Things improve.';
  historical.report.scenarioAnalysis = structuredClone(historical.stages.simulator.output);
  await store.updateDecision(record.id, historical);
  const reopened = await testStore(store.directory).init();
  const saved = await reopened.getDecision(record.id);
  assert.deepEqual(saved.report, historical.report);
  assert.equal(saved.report.confidence.score, outputs[5].confidence.score);
  assert.doesNotMatch(reportMarkdown(saved), /Partial scenario evidence|rating: withheld/);
  assert.ok(decisionIntegrityIssues({ ...saved, scenarioValidationVersion: 3 }).some((issue) => issue.includes('strategy-specific event')));
});

test('isolated Simulator smoke uses validated upstream stages, counts dispatches and never writes to its source', async (t) => {
  const store = await createStore(t);
  const telemetry = await new InferenceTelemetryStore(store.directory).init();
  const checkpoints = await new ComponentCheckpointStore(store.directory).init();
  const modelDigest = async () => '359d7dd4bcda' + 'a'.repeat(52);
  const ollama = { modelDigest, chatJSON: async (_prompt, options) => {
    if (options.phase === 'simulator-optimistic-initial') throw new OllamaError('Fixture timeout', 'OLLAMA_TIMEOUT', 504);
    return outputForStage(options);
  } };
  await store.updateSettings({ model: 'qwen3:4b', style: 'balanced', timeoutMs: 450_000, ollamaBaseUrl: 'http://127.0.0.1:11434' });
  const runner = new DecisionOrchestrator({ store, telemetry, checkpoints, ollama });
  const record = await runner.start({ title: 'Local validation', question: 'Which option should we try?' });
  await waitFor(runner.jobs.get(record.id));
  await telemetry.flush();
  const contents = () => Promise.all(['forkcast.json', 'component-checkpoints.json', 'inference-telemetry.json']
    .map((name) => fs.readFile(path.join(store.directory, name), 'utf8')));
  const before = await contents();
  for (const [mode, result] of [['optimistic', 'validated'], ['realistic', 'validated'], ['pessimistic', 'partial'], ['all', 'validated'], ['optimistic', 'failed']]) {
    const phases = [];
    const client = { modelDigest, chatJSON: async (_prompt, options) => {
      const { phase } = options;
      phases.push(phase);
      options.onRequestStart({ phase, model: 'qwen3:4b', attemptNumber: 1, startedAt: new Date().toISOString() });
      options.onTelemetry({ timestamp: new Date().toISOString(), prompt_eval_count: 110, eval_count: 30, requestDurationMs: 1, done_reason: 'stop' });
      if (phase.includes('strategy-row-')) return { strategyId: result === 'failed' ? 'option-b' : 'option-a', outcome: 'Unknown' };
      const scenario = outputForStage(options);
      if (result !== 'validated') scenario.strategyOutcomes[0].outcome = 'Some things happen.';
      return scenario;
    } };
    const summary = await smokeSimulator({ scenario: mode, sourceDirectory: store.directory, decisionId: record.id, ollama: client, signal: new AbortController().signal });
    assert.equal(summary.result, result);
    assert.equal(summary.components[0].checkpoint, 'hit');
    assert.equal(summary.scenario, mode);
    if (mode === 'all') assert.deepEqual(phases, ['simulator-optimistic-initial', 'simulator-realistic-initial', 'simulator-pessimistic-initial']);
    else assert.ok(phases.every((phase) => phase.startsWith('simulator-' + mode + '-')));
    assert.equal(summary.gaps.length, result === 'partial' ? 1 : 0);
    assert.equal(summary.providerRequests, mode === 'all' ? 3 : result === 'validated' ? 1 : 2);
    assert.equal(summary.generatedTokens.total, phases.length * 30);
    assert.equal(summary.promptTokens.total, phases.length * 110);
    assert.equal(summary.unavailableRows, result === 'partial' ? 1 : 0);
    assert.doesNotMatch(JSON.stringify(summary), /Some things happen|Which option/);
  }
  assert.deepEqual(await contents(), before);
});

test('Judge repairs selection of an option that fails a hard constraint and persists the assessment', async (t) => {
  const store = await createStore(t);
  const values = structuredClone(outputs);
  for (const stage of [values[0], values[3]]) {
    stage.strategies.forEach((strategy, index) => {
      strategy.projections = [{ metric: 'delivery', unit: 'days', value: 12 - index * 4, month: 1, basis: 'Estimate assumes the current staff handles each delivery in four working days.' }];
    });
  }
  values[5].recommendedStrategyId = 'option-b';
  values[5].alternatives = [{ strategyId: 'option-a', whyNot: 'Its expected delivery falls beyond the limit.' }];
  values[5].analystScoreReview.overrideReason = 'The shorter projected delivery justifies a pilot to verify the deadline.';
  values[5].agentDisagreements = ['strategist', 'analyst', 'revision', 'simulator'].map((stage) => ({
    stage, preferredStrategyIds: ['option-a'], resolution: 'The other option has a stronger fit but misses the deadline.',
  }));
  const calls = [];
  const ollama = { chatJSON: async (prompt, options) => {
    calls.push({ prompt, ...options });
    if (options.phase === 'judge-selection-initial') return judgeSelectionOutput(outputs[5]);
    return outputForStage(options, values);
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Delivery decision', question: 'Which plan can deliver on time?', measures: {
    requirements: [{ id: 'delivery_limit', label: 'Delivery deadline', kind: 'hard', metric: 'delivery', unit: 'days', operator: '<=', value: 10, month: 1 }],
  } });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.equal(saved.report.recommendedStrategyId, 'option-b');
  assert.equal(saved.report.comparativeScores[0].strategyId, 'option-a');
  assert.equal(saved.assessment.strategies[0].compliance, 'violated');
  assert.equal(saved.assessment.strategies[1].compliance, 'satisfied');
  assert.equal(saved.assessment.recommendation.status, 'conditional');
  const selectionCalls = calls.filter(({ phase }) => phase.startsWith('judge-selection-'));
  assert.deepEqual(selectionCalls.map(({ phase }) => phase), ['judge-selection-initial', 'judge-selection-semantic-repair']);
  assert.deepEqual(selectionCalls[0].schema.properties.recommendedStrategyId.enum, ['option-b']);
  const scenarioCalls = calls.filter(({ phase }) => /^simulator-(optimistic|realistic|pessimistic)-initial$/.test(phase));
  assert.equal(scenarioCalls.length, 3);
  assert.ok(scenarioCalls.every(({ numPredict }) => numPredict === 800));
  const reloaded = await testStore(store.directory).init();
  assert.deepEqual((await reloaded.getDecision(record.id)).assessment, saved.assessment);
});

test('Judge repairs a reversed Analyst score comparison in an alternative explanation', async (t) => {
  const store = await createStore(t);
  const values = structuredClone(outputs);
  values[1].evaluations[0].score = 85;
  values[1].evaluations[1].score = 75;
  const corrected = 'Analyst score (75) was lower than the recommended strategy score. This option commits before open questions are resolved.';
  const calls = [];
  const ollama = { chatJSON: async (prompt, options) => {
    if (options.phase.startsWith('judge-alternatives-')) {
      calls.push({ phase: options.phase, prompt });
      const whyNot = options.phase.endsWith('-initial') ? corrected.replace('lower', 'higher') : corrected;
      return { alternatives: [{ strategyId: 'option-b', whyNot }] };
    }
    return outputForStage(options, values);
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Judge evidence comparison', question: 'Which option best preserves flexibility?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.deepEqual(calls.map((item) => item.phase), ['judge-alternatives-initial', 'judge-alternatives-semantic-repair']);
  assert.match(calls[1].prompt, /75\/100, lower than the selected option's 85\/100/);
  assert.equal(saved.report.alternatives[0].whyNot, corrected);
  const explicitScore = "Analyst score of 75/100 is lower than the selected strategy's 85/100.";
  const compare = (whyNot) => judgeAlternativeScoreIssues([{ strategyId: 'option-b', whyNot }], 'option-a', values[1]);
  assert.deepEqual(compare(explicitScore), []);
  assert.equal(compare(explicitScore.replace('lower', 'higher')).length, 1);
  assert.equal(compare(explicitScore.replace('85', '90')).length, 1);
});

test('semantic repairs stay bounded and corrected evidence reaches the persisted report and export', async (t) => {
  const store = await createStore(t);
  const values = structuredClone(outputs);
  values[0].strategies[0].projections = [{ metric: 'cash_reserve', unit: 'INR', month: 6, value: 200_000, basis: 'Minimum reserve requirement' }];
  values[2].challenges[0].calculations = [{ operation: 'subtract', operands: [280_000, 200_000], result: 280_000, unit: 'INR' }];
  const forecast = { metric: 'cash_reserve', unit: 'INR', month: 6, value: 150_000, basis: 'Assumes three clients defer their renewal payments into the next period.' };
  const correction = 'Analyst score of 65/100 is lower than the selected strategy’s 70/100. Delivery also depends on an unverified handoff.';
  const scenarioPhases = [];
  const ollama = { chatJSON: async (prompt, options) => {
    const phase = options.phase;
    const response = outputForStage(options, values);
    if (/^simulator-(optimistic|realistic|pessimistic)-/.test(phase)) {
      scenarioPhases.push(phase);
      const [first] = response.strategyOutcomes;
      if (phase === 'simulator-optimistic-initial') Object.assign(first, { outcome: values[3].strategies[0].title, assumptions: 'invalid list', earlyWarnings: [] });
      if (phase.startsWith('simulator-realistic-')) first.outcome = 'Delayed renewals leave a cash reserve of INR 150,000 at month six.';
      if (phase === 'simulator-realistic-initial') {
        first.projections = [forecast];
        first.cashFlows = [{ unit: 'INR', month: 6, cashReceipts: 0, additionalExpenses: 130_000, fundingReceived: 0,
          debtProceeds: 0, debtRepayments: 0, basis: 'Assumes late renewals and a documented additional expense before review.' }];
      }
      if (phase.startsWith('simulator-pessimistic-')) Object.assign(first, {
        outcome: 'Delayed renewals leave a cash reserve of INR 130,000 at month six.', projections: [forecast],
      });
    }
    if (phase === 'judge-summary-initial') response.executiveSummary = 'The plan proceeds while maintaining a minimum cash reserve of INR 200,000 at month six.';
    if (phase === 'judge-summary-semantic-repair') assert.match(prompt, /treats a requirement or estimate as confirmed/);
    if (phase === 'judge-alternatives-initial') response.alternatives[0].whyNot = correction.replace('lower', 'higher');
    if (phase === 'judge-alternatives-semantic-repair') response.alternatives[0].whyNot = correction;
    if (phase === 'judge-risks-initial') response.riskAnalysis = [{ risk: 'The cash exposure is INR 280,000 - INR 200,000 = INR 280,000.', severity: 'medium', mitigation: 'Test the cash inputs before taking action.' }];
    return response;
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Verify scenario evidence', question: 'Which transition is affordable?',
    context: 'Decision horizon: six months.\nStarting capital: INR 1,000,000.\nMonthly fixed expenses: INR 120,000.',
    constraints: ['Minimum ending cash reserve: INR 200,000'],
  });
  const job = orchestrator.jobs.get(record.id);
  await waitFor(job);
  const reopened = await testStore(store.directory).init();
  const saved = await reopened.getDecision(record.id);
  assert.equal(saved?.status, 'completed', (await store.getDecision(record.id)).error);
  assert.equal(saved.integrityVersion, 7);
  assert.deepEqual(scenarioPhases, ['simulator-optimistic-initial', 'simulator-optimistic-semantic-repair', 'simulator-realistic-initial', 'simulator-pessimistic-initial']);
  const selected = saved.assessment.strategies[0];
  assert.equal(selected.compliance, 'unknown');
  assert.equal(selected.scenarios[1].checks[0].status, 'violated');
  assert.equal(selected.scenarios[2].checks[0].status, 'unknown');
  assert.ok(saved.assessment.scenarioGaps.some((item) => item.type === 'pessimistic'));
  assert.ok(saved.assessment.findings.some((item) => item.code === 'incorrect_arithmetic'));
  assert.equal(saved.assessment.recommendation.status, 'conditional');
  assert.match(saved.report.executiveSummary, /provisional/);
  assert.equal(saved.report.alternatives[0].whyNot, correction);
  assert.equal(saved.report.alternatives[0].whyNot, saved.stages.judge.output.alternatives[0].whyNot);
  assert.match(saved.report.riskAnalysis[0].risk, /unavailable after validation/);
  assert.equal(saved.report.riskAnalysis[0].severity, 'unspecified');
  assert.ok(saved.report.riskAnalysis.every(({ risk }) => !risk.includes('= INR 280,000')));
  assert.match(reportMarkdown(saved), /Analyst score of 65\/100 is lower/);
  assert.doesNotMatch(reportMarkdown(saved), /Analyst score of 65\/100 is higher/);
  assert.ok(analysisViewData(saved).assessment.calculations.some((item) => item.includes('computed 80,000 INR')));

  const baseline = new DecisionOrchestrator({ store, ollama: { chatJSON: async (_, options) => outputForStage(options) } });
  const complete = await baseline.start({ title: 'Historical fixture', question: 'Which path should we try?' });
  await waitFor(baseline.jobs.get(complete.id));
  const historic = await store.getDecision(complete.id);
  delete historic.scenarioValidationVersion;
  historic.id = 'historical-v4-report';
  historic.integrityVersion = 4;
  const stageOutputs = Object.fromEntries(Object.entries(historic.stages).map(([key, stage]) => [key, stage.output]));
  historic.assessment = evaluateDecision(historic, stageOutputs);
  assert.equal(isValidStore({ ...reopened.data, decisions: [saved, historic] }), true);
  assert.equal(analysisViewData(historic).assessment.calculations.length, 0);
});

test('Judge assembly preserves all required fields and derives score review from Analyst data', () => {
  const selection = judgeSelectionOutput(outputs[5]);
  const components = {
    selection,
    summary: judgeComponentOutput('judge-summary-initial'),
    confidenceReasons: judgeComponentOutput('judge-confidence-reasons-initial'),
    alternatives: judgeComponentOutput('judge-alternatives-initial'),
    risks: judgeComponentOutput('judge-risks-initial'),
    assumptions: judgeComponentOutput('judge-assumptions-initial'),
    actions: judgeComponentOutput('judge-actions-initial'),
    disagreements: { agentDisagreements: [] },
  };
  const assembled = assembleJudgeOutput(components, outputs[1]);
  assert.deepEqual(Object.keys(assembled).sort(), [
    'executiveSummary', 'recommendedStrategyId', 'recommendation', 'confidence', 'reasons', 'alternatives',
    'riskAnalysis', 'assumptions', 'uncertainties', 'actionPlan', 'analystScoreReview', 'agentDisagreements',
  ].sort());
  assert.deepEqual(assembled.analystScoreReview.ranking, [
    { strategyId: 'option-a', score: 70, rank: 1 }, { strategyId: 'option-b', score: 65, rank: 2 },
  ]);
  assert.equal(assembled.analystScoreReview.selectedStrategyId, 'option-a');
  assert.equal(assembled.analystScoreReview.selectedScore, 70);
  assert.equal(assembled.recommendedStrategyId, 'option-a');
  assert.equal(validateAgentOutput('judge', assembled), true);
  const summarySchema = judgeSummarySchema();
  const confidenceReasonsSchema = judgeConfidenceReasonsSchema();
  assert.deepEqual(summarySchema.required, ['executiveSummary', 'recommendation']);
  assert.deepEqual(confidenceReasonsSchema.required, ['confidence', 'reasons']);
  assert.equal(summarySchema.additionalProperties, false);
  assert.equal(confidenceReasonsSchema.additionalProperties, false);
});

test('Judge risk and action requests share selected-strategy schedule evidence and repair conflicting allocations', async (t) => {
  const store = await createStore(t);
  const values = structuredClone(outputs);
  const selectedSchedule = 'Allocate 4 hours/week for job applications and 2 hours/week for YouTube production.';
  const alternativeSchedule = 'Alternative schedule: 2 hours/day for YouTube production and 6 hours/day for job applications.';
  values[3].strategies[0].description = selectedSchedule;
  values[3].strategies[1].description = alternativeSchedule;
  const judge = structuredClone(values[5]);
  judge.riskAnalysis = [{
    risk: 'The workload may become uneven.', severity: 'medium',
    mitigation: 'Keep 4 hours/week for job applications and 2 hours/week for YouTube production.',
  }];
  judge.actionPlan = [{
    timeframe: 'This week',
    action: 'Keep 4 hours/week for applications and 2 hours/week for YouTube production.',
  }];
  const calls = [];
  const ollama = { chatJSON: async (prompt, options) => {
    calls.push({ prompt, phase: options.phase, stage: options.stage });
    if (options.phase === 'judge-risks-initial') return {
      riskAnalysis: [{ risk: 'The workload may become uneven.', severity: 'medium', mitigation: 'Allocate 4 hours/day for applications and 2 hours/day for YouTube.' }],
    };
    if (options.phase === 'judge-actions-initial') return {
      actionPlan: [{ timeframe: 'This week', action: 'Allocate 3 hours/week for applications and 2 hours/week for YouTube.' }],
    };
    return outputForStage(options, values, judge);
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Keep Judge schedule consistent', question: 'How should these activities be balanced?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  const initialRiskPrompt = calls.find((call) => call.phase === 'judge-risks-initial')?.prompt;
  const initialActionPrompt = calls.find((call) => call.phase === 'judge-actions-initial')?.prompt;
  const riskRepairPrompt = calls.find((call) => call.phase === 'judge-risks-semantic-repair')?.prompt;
  const actionRepairPrompt = calls.find((call) => call.phase === 'judge-actions-semantic-repair')?.prompt;

  assert.equal(saved.status, 'completed', saved.error);
  assert.equal(riskRepairPrompt, undefined);
  assert.ok(actionRepairPrompt?.includes('actionPlan[0].action includes an unverified numeric schedule'));
  for (const prompt of [initialRiskPrompt, initialActionPrompt]) {
    assert.ok(prompt.includes('authoritativeSelectedStrategyScheduleEvidence'));
    assert.ok(prompt.includes(selectedSchedule));
    assert.ok(prompt.includes('Preserve the selected strategy'));
    assert.ok(prompt.includes('Do not invent numeric hours, days, or frequencies'));
    assert.ok(prompt.includes('do not borrow schedules from alternative strategies'));
    assert.equal(prompt.includes(alternativeSchedule), false, 'alternative schedule text must not be passed to these components');
  }
  assert.equal(saved.stages.judge.output.riskAnalysis[0].risk, 'The workload may become uneven.');
  assert.match(saved.stages.judge.output.riskAnalysis[0].mitigation, /unavailable after validation/);
  assert.match(saved.stages.judge.output.actionPlan[0].action, /4 hours\/week.*2 hours\/week/);
});

test('Judge requests disagreements only for positions that differ and validates their exact IDs', async (t) => {
  const store = await createStore(t);
  const values = structuredClone(outputs);
  values[3].recommendedStrategyId = 'option-b';
  values[5].agentDisagreements = [{
    stage: 'revision', preferredStrategyIds: ['option-b'],
    resolution: 'The revision favored the option with the clearer near-term transition plan.',
  }];
  const calls = [];
  const orchestrator = new DecisionOrchestrator({ store, ollama: { chatJSON: async (prompt, options) => {
    calls.push({ prompt, ...options });
    return outputForStage(options, values);
  } } });
  const record = await orchestrator.start({ title: 'Judge differences between agents', question: 'Which direction fits best?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.deepEqual(saved.stages.judge.output.agentDisagreements, values[5].agentDisagreements);
  const disagreementCall = calls.find((call) => call.phase === 'judge-disagreements-initial');
  assert.ok(disagreementCall);
  assert.deepEqual(disagreementCall.schema.properties.agentDisagreements.items.properties.stage.enum, ['revision']);
  assert.match(disagreementCall.prompt, /only the listed earlier-agent positions that differ/);
});

test('Judge repairs a short lower-score override and reports only actual agent disagreements', async (t) => {
  const store = await createStore(t);
  const values = structuredClone(outputs);
  values[5].recommendedStrategyId = 'option-b';
  values[5].analystScoreReview.overrideReason = 'The evidence favors B for a specific implementation constraint.';
  values[5].alternatives = [{ strategyId: 'option-a', whyNot: 'A scores higher, but it does not address the immediate transition constraint.' }];
  values[5].agentDisagreements = ['strategist', 'analyst', 'revision', 'simulator'].map((stage) => ({
    stage,
    preferredStrategyIds: ['option-a'],
    resolution: `${stage} favored A due to its stronger general fit, while the recorded constraint supports choosing B.`,
  }));
  const calls = [];
  let selectionAttempt = 0;
  const orchestrator = new DecisionOrchestrator({ store, ollama: { chatJSON: async (prompt, options) => {
    calls.push({ prompt, ...options });
    if (options.stage === 'judge' && options.phase.startsWith('judge-selection')) {
      selectionAttempt += 1;
      const selection = judgeSelectionOutput(values[5]);
      if (selectionAttempt === 1) selection.overrideReason = 'Short reason.';
      return selection;
    }
    return outputForStage(options, values);
  } } });
  const record = await orchestrator.start({ title: 'Judge justified score override', question: 'Which option handles the time constraint?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);

  assert.equal(saved.status, 'completed', saved.error);
  assert.equal(saved.stages.judge.output.recommendedStrategyId, 'option-b');
  assert.equal(saved.stages.judge.output.analystScoreReview.selectedScore, 65);
  assert.equal(saved.stages.judge.output.analystScoreReview.overrideReason, values[5].analystScoreReview.overrideReason);
  assert.deepEqual(saved.stages.judge.output.agentDisagreements, values[5].agentDisagreements);
  const initial = calls.find((call) => call.phase === 'judge-selection-initial');
  const repair = calls.find((call) => call.phase === 'judge-selection-semantic-repair');
  const disagreements = calls.find((call) => call.phase === 'judge-disagreements-initial');
  assert.ok(initial && repair && disagreements);
  assert.strictEqual(repair.schema, initial.schema);
  assert.equal(repair.numPredict, initial.numPredict);
  assert.deepEqual(disagreements.schema.properties.agentDisagreements.items.properties.stage.enum, ['strategist', 'analyst', 'revision', 'simulator']);
  assert.equal(saved.report.recommendedStrategyId, 'option-b');
  assert.equal(saved.report.analystScoreReview.selectedScore, 65);
});

test('invalid Judge summary component cannot complete or persist a partial final stage', async (t) => {
  const store = await createStore(t);
  const phases = [];
  const ollama = { chatJSON: async (_prompt, options) => {
    phases.push(options.phase);
    if (options.stage === 'judge' && options.phase.startsWith('judge-summary')) return { recommendation: 'Incomplete summary.' };
    return outputForStage(options);
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Reject incomplete Judge narrative', question: 'Which option should be selected?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'failed');
  assert.equal(saved.stages.judge.status, 'failed');
  assert.equal(saved.stages.judge.output, null);
  assert.equal(saved.report, null);
  assert.ok(phases.includes('judge-summary-semantic-repair'));
  assert.ok(!phases.includes('judge-alternatives-initial'));
  assert.match(saved.error, /component summary failed validation/);
});

test('Judge summary semantic repair is triggered by generic schema-example placeholders', async (t) => {
  for (const field of ['executiveSummary', 'recommendation']) {
    const store = await createStore(t);
    const phases = [];
    const prompts = [];
    const ollama = { chatJSON: async (prompt, options) => {
      phases.push(options.phase);
      prompts.push({ phase: options.phase, prompt });
      const value = outputForStage(options);
      if (options.phase === 'judge-summary-initial') return { ...value, [field]: 'string' };
      return value;
    } };
    const orchestrator = new DecisionOrchestrator({ store, ollama });
    const record = await orchestrator.start({ title: `Repair Judge ${field}`, question: 'Which option should be selected?' });
    await waitFor(orchestrator.jobs.get(record.id));
    const saved = await store.getDecision(record.id);
    const repair = prompts.find((item) => item.phase === 'judge-summary-semantic-repair');

    assert.equal(saved.status, 'completed', saved.error);
    assert.ok(phases.includes('judge-summary-semantic-repair'), field);
    assert.ok(repair?.prompt.includes(`output.${field} is unresolved placeholder text`), field);
    assert.notEqual(saved.stages.judge.output[field], 'string', field);
    assert.notEqual(saved.report[field], 'string', field);
  }
});

test('Judge alternative component rejects missing, duplicate, and unknown strategy references', async (t) => {
  const cases = [
    { name: 'missing strategy', alternatives: [], expected: /at least 1 items|omitted revised strategies/ },
    { name: 'duplicate strategy', alternatives: [
      { strategyId: 'option-b', whyNot: 'The first duplicate still cannot satisfy distinct coverage.' },
      { strategyId: 'option-b', whyNot: 'The second duplicate still cannot satisfy distinct coverage.' },
    ], expected: /at most 1 items|repeated strategy IDs/ },
    { name: 'unknown strategy', alternatives: [{ strategyId: 'unknown-option', whyNot: 'This reference is not in the revised strategy set.' }], expected: /strategyId must be one of: option-b|unknown IDs/ },
  ];
  for (const scenario of cases) {
    const store = await createStore(t);
    const phases = [];
    const ollama = { chatJSON: async (_prompt, options) => {
      phases.push(options.phase);
      if (options.stage === 'judge' && options.phase.startsWith('judge-alternatives')) return { alternatives: structuredClone(scenario.alternatives) };
      return outputForStage(options);
    } };
    const orchestrator = new DecisionOrchestrator({ store, ollama });
    const record = await orchestrator.start({ title: `Reject ${scenario.name}`, question: 'Which strategy should be chosen?' });
    await waitFor(orchestrator.jobs.get(record.id));
    const saved = await store.getDecision(record.id);
    assert.equal(saved.status, 'failed', scenario.name);
    assert.equal(saved.stages.judge.status, 'failed', scenario.name);
    assert.equal(saved.stages.judge.output, null, scenario.name);
    assert.equal(saved.report, null, scenario.name);
    assert.ok(phases.includes('judge-alternatives-semantic-repair'), scenario.name);
    assert.match(saved.error, scenario.expected, scenario.name);
  }
});

test('malformed and truncated Judge summary responses fail without persisting a partial report', async (t) => {
  const cases = [
    { name: 'truncated', raw: { __rawResponse: true, content: '{"executiveSummary":"', doneReason: 'length' }, expected: /truncated at its token limit/i },
    { name: 'non-object JSON', raw: { __rawResponse: true, content: '[]', doneReason: 'stop' }, expected: /single JSON object/i },
  ];
  for (const scenario of cases) {
    const store = await createStore(t);
    const requests = [];
    const ollama = createMockOllamaProvider([
      outputs[5], scenario.raw, scenario.raw,
    ], requests);
    const orchestrator = new DecisionOrchestrator({ store, ollama });
    const record = await orchestrator.start({ title: `Reject ${scenario.name} Judge summary`, question: 'Which strategy fits?' });
    await waitFor(orchestrator.jobs.get(record.id));
    const saved = await store.getDecision(record.id);
    assert.equal(saved.status, 'failed');
    assert.equal(saved.stages.judge.status, 'failed');
    assert.equal(saved.stages.judge.output, null);
    assert.equal(saved.report, null);
    assert.ok(!requests.some((request) => Object.hasOwn(request.format?.properties ?? {}, 'reasons')),
      'the confidence/reasons and later components must not start after summary parsing fails');
    assert.match(saved.error, scenario.expected);
  assert.equal(requests.length, 16, 'fourteen earlier components, Judge selection, and two summary provider attempts');
  }
});

test('Judge isolates rejected prose even after a structural retry and preserves required identities', async (t) => {
  const store = await createStore(t);
  const values = structuredClone(outputs);
  const claim = 'This option meets all hard constraints.';
  values[3].recommendedStrategyId = 'option-b';
  const judge = values[5];
  judge.agentDisagreements = [{ stage: 'revision', preferredStrategyIds: ['option-b'], resolution: claim }];
  judge.executiveSummary = 'A limited pilot allows review. ' + claim;
  judge.confidence.rationale = claim;
  judge.reasons.push(claim);
  judge.riskAnalysis = [{ risk: claim, severity: 'high', mitigation: 'The target is INR 999,999.' }];
  const phases = [];
  const runner = new DecisionOrchestrator({ store, ollama: { chatJSON: async (_, options) => {
    phases.push(options.phase);
    if (options.phase === 'judge-risks-initial') return { riskAnalysis: 'wrong shape' };
    return outputForStage(options, values);
  } } });
  const record = await runner.start({ title: 'Judge gaps', question: 'Which option should we trial?' });
  await waitFor(runner.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.deepEqual(phases.filter((p) => p.startsWith('judge-') && p.includes('semantic-repair')), ['judge-risks-semantic-repair']);
  assert.deepEqual(saved.report.riskAnalysis, [{ risk: 'Risk description unavailable after validation.',
    severity: 'unspecified', mitigation: 'Mitigation unavailable after validation.' }]);
  assert.equal(saved.report.executiveSummary, 'A limited pilot allows review.');
  assert.match(saved.report.confidence.rationale, /unavailable after validation/);
  assert.deepEqual(saved.report.reasons.slice(0, 2), outputs[5].reasons);
  assert.deepEqual(saved.report.agentDisagreements[0].preferredStrategyIds, ['option-b']);
  assert.match(saved.report.agentDisagreements[0].resolution, /unavailable after validation/);
  assert.doesNotMatch(reportMarkdown(saved), /999,999|meets all hard constraints/);
  assert.deepEqual(decisionIntegrityIssues(saved), []);
});

test('Run 7 Judge-only retry isolates financial prose, preserves five stages and reloads the conditional report', async (t) => {
  const store = await createStore(t);
  const telemetry = await new InferenceTelemetryStore(store.directory).init();
  const phases = [];
  let retry = false;
  const good = { risk: 'Supplier delays interrupt production.', severity: 'medium', mitigation: 'Qualify a second supplier.' };
  const claim = 'The strategy meets the required cash reserve.';
  const runner = new DecisionOrchestrator({ store, telemetry, ollama: { chatJSON: async (_, options) => {
    phases.push(options.phase);
    const result = outputForStage(options);
    if (options.phase === 'simulator-pessimistic-initial') {
      result.strategyOutcomes[0].outcome = outputs[4].scenarios[1].strategyOutcomes[0].outcome;
    }
    if (options.phase === 'judge-risks-initial') {
      if (!retry) throw new OllamaError('Fixture interruption', 'OLLAMA_TRUNCATED', 502);
      result.riskAnalysis = [
        good,
        { risk: 'Collections may slip. ' + claim, severity: 'high', mitigation: 'Verify payment dates. The target is INR 999,999.' },
        { risk: 'Renewals could stall.', severity: 'medium', mitigation: claim },
      ];
    }
    if (options.phase === 'judge-assumptions-initial') {
      result.assumptions = ['Client demand remains stable.', claim];
      result.uncertainties = ['Projected cash is INR 888,888.'];
    }
    return result;
  } } });
  const record = await runner.start({ title: 'Review operating risk', question: 'Which approach preserves flexibility?',
    measures: { requirements: [{ id: 'reserve', label: 'Ending reserve', metric: 'cash_reserve', kind: 'hard',
      operator: '>=', month: 6, unit: 'INR', value: 200000 }] } });
  await waitFor(runner.jobs.get(record.id));
  const failed = await store.getDecision(record.id);
  assert.equal(failed.stages.judge.status, 'failed');
  assert.ok(failed.assessment.scenarioGaps.length);
  const prior = structuredClone(failed.stages);
  delete prior.judge;
  assert.equal(Object.keys(prior).length, 5);
  retry = true;
  phases.length = 0;
  await runner.retryFailedStage(record.id);
  await waitFor(runner.jobs.get(record.id));
  await telemetry.flush();
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.ok(phases.every((phase) => phase.startsWith('judge-') && !phase.includes('semantic-repair')));
  assert.equal(phases.filter((phase) => phase.startsWith('judge-risks')).length, 1);
  const risks = telemetry.forDecision(record.id).at(-1).stages.at(-1).components.find((item) => item.component === 'risks');
  assert.deepEqual([risks.repairType, risks.repairOutcome], ['judge-fields', 'partial']);
  for (const [key, stage] of Object.entries(prior)) {
    assert.equal(stage.status, 'completed');
    assert.deepEqual(saved.stages[key], stage);
    assert.deepEqual(saved.runHistory.at(-1).stages[key], stage);
  }
  const reopened = await (await testStore(store.directory).init()).getDecision(record.id);
  assert.deepEqual(reopened.report, saved.report);
  assert.deepEqual(decisionIntegrityIssues(reopened), []);
  const { report } = reopened;
  assert.deepEqual(report.riskAnalysis[0], good);
  assert.deepEqual(report.riskAnalysis[1], { risk: 'Collections may slip.', severity: 'high', mitigation: 'Verify payment dates.' });
  assert.match(report.riskAnalysis[2].mitigation, /unavailable after validation/);
  assert.equal(report.assumptions[0], 'Client demand remains stable.');
  assert.equal(report.requirementTargets[0].status, 'unknown');
  assert.equal(report.confidence.level, 'unavailable');
  assert.equal(report.confidence.score, undefined);
  assert.equal(reopened.assessment.recommendation.status, 'conditional');
  const markdown = reportMarkdown(reopened);
  assert.ok(markdown.includes(analysisViewData(reopened).judgePlan.requirementSummary));
  assert.match(markdown, /1 unknown/);
  assert.match(markdown, /Supplier delays interrupt production/);
  assert.match(markdown, /200,000 INR/);
  assert.doesNotMatch(markdown + JSON.stringify(report), /999,999|888,888|meets the required cash reserve/);
});

test('retry from a failed final-stage summary preserves the first five outputs and completes the same decision', async (t) => {
  const store = await createStore(t);
  const requests = [];
  const rawTruncated = { __rawResponse: true, content: '{"executiveSummary":"', doneReason: 'length' };
  const ollama = createMockOllamaProvider([outputs[5], rawTruncated, rawTruncated, outputs[5]], requests);
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Retry final report only', question: 'Which strategy is best supported?' });
  await waitFor(orchestrator.jobs.get(record.id));
  let failed = await store.getDecision(record.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.currentStage, null);
  assert.equal(failed.stages.judge.status, 'failed');
  assert.equal(failed.report, null);
  const preserved = Object.fromEntries(['strategist', 'analyst', 'devilsAdvocate', 'revision', 'simulator']
    .map((stage) => [stage, structuredClone(failed.stages[stage].output)]));
  assert.ok(Object.values(preserved).every(Boolean));
  // Reproduce the saved decision's state after an earlier retry cleared its lineage.
  await store.updateDecision(record.id, { strategyTracking: null });
  failed = await store.getDecision(record.id);
  assert.equal(failed.strategyTracking, null);
  const requestCountBeforeRetry = requests.length;

  const retried = await orchestrator.retryFailedStage(record.id);
  assert.equal(retried.id, record.id);
  assert.equal(retried.currentStage, 'judge');
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);

  assert.equal(saved.id, record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.equal(saved.runHistory.length, 1);
  for (const stage of Object.keys(preserved)) {
    assert.deepEqual(saved.stages[stage].output, preserved[stage], `${stage} output must remain unchanged`);
    assert.deepEqual(saved.runHistory[0].stages[stage].output, preserved[stage], `${stage} prior-run snapshot must remain unchanged`);
  }
  assert.equal(saved.report.recommendedStrategyId, outputs[5].recommendedStrategyId);
  assert.deepEqual(saved.strategyTracking.originalStrategyIds, outputs[0].strategies.map((item) => item.id));
  assert.deepEqual(saved.strategyTracking.revisedStrategyIds, outputs[3].strategies.map((item) => item.id));
  assert.deepEqual(saved.report.comparativeScores, outputs[1].evaluations.map((item, index) => ({
    strategyId: item.strategyId, score: item.score, rank: index + 1,
  })));
  assert.deepEqual(saved.report.scenarioAnalysis, preserved.simulator);
  const retryRequests = requests.slice(requestCountBeforeRetry);
  assert.ok(retryRequests.length > 0);
  assert.ok(retryRequests.every((request) => request.messages?.[1]?.content.includes('Judge ·') && request.format?.type === 'object'),
    'retry should issue only structured Judge component requests');
  assert.ok(!retryRequests.some((request) => Object.hasOwn(request.format?.properties ?? {}, 'viableStrategyIds')),
    'retry must not rerun Simulator');
});

test('agents execute in sequence, pass earlier outputs, and persist the final recommendation', async (t) => {
  const store = await createStore(t);
  const prompts = [];
  const schemas = [];
  const ollama = { chatJSON: async (prompt, options) => { prompts.push(prompt); schemas.push(options.schema); if (prompts.length === 1) options.onRetry?.({ attempt: 1, reason: 'OLLAMA_EMPTY' }); return outputForStage(options); } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'A considered move', question: 'Should I change paths?', context: 'Six months available', objectives: 'Learn and limit downside', constraints: ['Six months'], alternatives: [] });
  const job = orchestrator.jobs.get(record.id);
  await waitFor(job);
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.equal(saved.report.recommendedStrategyId, 'option-a');
  assert.deepEqual(saved.report.strategyTracking.originalStrategyIds, ['option-a', 'option-b']);
  assert.deepEqual(saved.report.strategyTracking.revisedStrategyIds, ['option-a', 'option-b']);
  assert.deepEqual(saved.report.originalStrategies.map(({ id }) => id), saved.report.revisedStrategies.map(({ id }) => id));
  assert.deepEqual(saved.report.comparativeScores, [{ strategyId: 'option-a', score: 70, rank: 1 }, { strategyId: 'option-b', score: 65, rank: 2 }]);
  assert.equal(saved.report.challengeResolutions[0].challengeId, 'challenge-01');
  assert.deepEqual(saved.stages.revision.output.objectives, outputs[0].objectives, 'revision must copy the complete original objectives array exactly');
  assert.deepEqual(saved.stages.revision.output.strategies.map((item) => item.id), outputs[0].strategies.map((item) => item.id));
  assert.deepEqual(saved.stages.revision.output.challengeResolutions, outputs[3].challengeResolutions, 'every supplied challenge is resolved exactly once');
  assert.equal(saved.report.challengeResolutions[0].challenge, outputs[2].challenges[0].weakness, 'report enrichment uses authoritative Devil\'s Advocate data');
  assert.equal(saved.report.challengeResolutions[0].failureCondition, outputs[2].challenges[0].failureCondition);
  assert.equal(saved.report.challengeResolutions[0].mitigation, outputs[2].challenges[0].mitigation);
  assert.deepEqual(saved.stages.devilsAdvocate.output.challenges.map((item) => item.challengeId), ['challenge-01', 'challenge-02']);
  assert.ok(saved.report.scenarioAnalysis.scenarios.every((scenario) => scenario.strategyOutcomes.length === 2));
  assert.deepEqual(saved.report.riskAnalysis, []);
  assert.match(reportMarkdown(saved), /No validated Judge risk entries/);
  assert.equal(validateAgentOutput('report', saved.report), true);
  assert.ok(['strategist', 'analyst', 'devilsAdvocate', 'revision', 'simulator', 'judge'].every((stage) =>
    Date.parse(saved.stages[stage].startedAt) <= Date.parse(saved.stages[stage].completedAt)));
  assert.match(saved.stages.judge.notes[0], /No validated Judge risk entries/);
  assert.equal(prompts.length, 20);
  assert.match(prompts[1], /initialStrategy/);
  assert.match(prompts[2], /Stress-test only the supplied strategies/);
  assert.match(prompts[2], /EXACT-STRATEGY-TAIL/);
  assert.match(prompts[3], /only decision-wide blind spots/);
  assert.match(prompts[3], /Make the full change/);
  assert.match(prompts[4], /only this supplied strategy/);
  assert.match(prompts[4], /EXACT-STRATEGY-TAIL/);
  assert.match(prompts[5], /Make the full change/);
  assert.match(prompts[6], /Return only recommendedStrategyId and confidence/);
  assert.doesNotMatch(prompts[6], /Return every original strategy/);
  assert.match(prompts[7], /Return only knownFacts and assumptions/);
  assert.match(prompts[7], /knownFacts and assumptions/);
  assert.match(prompts[8], /challenge-01/);
  assert.match(prompts[8], /revisedStrategies/);
  assert.match(prompts[8], /Resolve exactly these challenge IDs/);
  assert.match(prompts[8], /revisedStrategies/);
  assert.match(prompts[9], /gives every supplied revised strategy scenario coverage/);
  assert.match(prompts[10], /optimistic scenario/);
  assert.match(prompts[11], /realistic scenario/);
  assert.match(prompts[12], /pessimistic scenario/);
  assert.match(prompts[13], /Recommendation Selection/);
  assert.match(prompts[13], /authoritativeAnalystRanking/);
  assert.match(prompts[13], /challenge-01/);
  assert.match(prompts[14], /Executive Summary and Recommendation/);
  assert.match(prompts[15], /Confidence and Supporting Reasons/);
  assert.match(prompts[16], /Alternative Strategies/);
  assert.match(prompts[17], /Risk Register/);
  const strategistSchema = structuredClone(outputSchemas.strategist);
  const analystSchema = structuredClone(outputSchemas.analyst);
  delete strategistSchema.properties.strategies.items.properties.cashFlows;
  delete analystSchema.properties.evaluations.items.properties.cashFlows;
  assert.deepEqual(schemas.slice(0, 2), [strategistSchema, analystSchema]);
  assert.deepEqual(Object.keys(schemas[2].properties), ['challenges']);
  assert.deepEqual(schemas[2].properties.challenges.items.properties.strategyId.enum, ['option-a', 'option-b']);
  assert.deepEqual(Object.keys(schemas[3].properties), ['blindSpots', 'alternativeInterpretation', 'assumptionsToTest']);
  assert.deepEqual(schemas[4].properties.id.enum, ['option-a']);
  assert.deepEqual(schemas[5].properties.id.enum, ['option-b']);
  assert.deepEqual(schemas[6].properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.deepEqual(Object.keys(schemas[6].properties), ['recommendedStrategyId', 'confidence']);
  assert.deepEqual(Object.keys(schemas[7].properties), ['knownFacts', 'assumptions']);
  assert.deepEqual(schemas[8].properties.challengeResolutions.items.properties.disposition.enum, ['accepted', 'rejected']);
  assert.deepEqual(schemas[9].properties.strongestOption.enum, ['option-a', 'option-b']);
  assert.deepEqual(schemas[10].properties.type.enum, ['optimistic']);
  assert.deepEqual(schemas[11].properties.type.enum, ['realistic']);
  assert.deepEqual(schemas[12].properties.type.enum, ['pessimistic']);
  assert.deepEqual(schemas[13].properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.deepEqual(Object.keys(schemas[13].properties), ['recommendedStrategyId', 'overrideReason']);
  assert.deepEqual(Object.keys(schemas[14].properties), ['executiveSummary', 'recommendation']);
  assert.deepEqual(Object.keys(schemas[15].properties), ['confidence', 'reasons']);
  assert.doesNotMatch(prompts[14], /Required output shape/);
  assert.deepEqual(job.events.filter((e) => e.type === 'stage' && e.status === 'completed').map((e) => e.stage), ['strategist', 'analyst', 'devilsAdvocate', 'revision', 'simulator', 'judge']);
  assert.ok(job.events.some((event) => event.type === 'stage' && event.retryReason === 'OLLAMA_EMPTY' && event.retryAttempt === 1));
});

test('Revision revises strategies separately, repairs bad IDs, and generates metadata and resolutions independently', async (t) => {
  const store = await createStore(t);
  const calls = [];
  const originalObjectives = [...outputs[0].objectives];
  let strategyACalls = 0;
  const ollama = { chatJSON: async (prompt, options) => {
    calls.push({ prompt, ...options });
    if (options.stage !== 'revision') return outputForStage(options);
    if (options.phase === 'revision-strategy-1-initial' && strategyACalls++ === 0) {
      return { ...revisionStrategyOutput(0), id: 'option-b' };
    }
    return outputForStage(options);
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Validate split Revision', question: 'Which route preserves options?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.deepEqual(saved.stages.revision.output.objectives, originalObjectives);

  const strategyInitial = calls.find((call) => call.phase === 'revision-strategy-1-initial');
  const strategyRepair = calls.find((call) => call.phase === 'revision-strategy-1-semantic-repair');
  const recommendation = calls.find((call) => call.phase === 'revision-metadata-recommendation-initial');
  const evidence = calls.find((call) => call.phase === 'revision-metadata-evidence-initial');
  const resolution = calls.find((call) => call.phase === 'revision-challenge-resolutions-initial');
  assert.ok(strategyInitial && strategyRepair && recommendation && evidence && resolution, 'strategy repair, metadata and challenge-resolution requests ran');
  assert.deepEqual(strategyInitial.schema.properties.id.enum, ['option-a']);
  assert.deepEqual(calls.find((call) => call.phase === 'revision-strategy-2-initial').schema.properties.id.enum, ['option-b']);
  assert.deepEqual(recommendation.schema.properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.deepEqual(recommendation.schema.required, ['recommendedStrategyId', 'confidence']);
  assert.deepEqual(Object.keys(evidence.schema.properties), ['knownFacts', 'assumptions']);
  assert.deepEqual(resolution.schema.properties.challengeResolutions.items.properties.challengeId.enum, ['challenge-01', 'challenge-02']);
  assert.strictEqual(strategyRepair.schema, strategyInitial.schema);
  assert.equal(strategyRepair.numPredict, strategyInitial.numPredict);
  assert.equal(strategyRepair.stage, strategyInitial.stage);
  assert.ok(strategyInitial.numPredict < 1200, 'per-strategy generation stays below the old bundled cap');
  assert.deepEqual([recommendation.numPredict, evidence.numPredict], [180, 220]);
  assert.ok(recommendation.prompt.length < 5000, `recommendation prompt should be bounded; received ${recommendation.prompt.length}`);
  assert.ok(evidence.prompt.length < 5000, `evidence prompt should be bounded; received ${evidence.prompt.length}`);
  assert.ok(resolution.numPredict <= stageOutputBudget('revision', 'balanced', 2));
  assert.match(strategyInitial.prompt, /Use strategy ID "option-a"/);
  assert.doesNotMatch(strategyInitial.prompt, /authoritativeStrategyId/);
  assert.match(strategyInitial.prompt, /analystEvaluation/);
  assert.match(strategyInitial.prompt, /devilAdvocateChallenges/);
  assert.doesNotMatch(strategyInitial.prompt, /"objectives"/i, 'model is never asked to regenerate objectives');
  assert.match(recommendation.prompt, /Return only recommendedStrategyId and confidence/);
  assert.match(evidence.prompt, /Return only knownFacts and assumptions/);
  assert.match(evidence.prompt, /do not infer a fact from an unverified assumption/i);
  assert.doesNotMatch(recommendation.prompt, /challengeResolutions|knownFacts|responseToCriticism/);
  assert.match(resolution.prompt, /Resolve exactly these challenge IDs, once each/);
  assert.match(resolution.prompt, /revisedStrategies/);
});

test('Strategist metadata rows fail before partial assessments are persisted', async (t) => {
  const store = await createStore(t);
  const malformed = structuredClone(outputs[0]);
  for (const id of ['recommendedStrategyId', 'confidence', 'knownFacts']) {
    malformed.strategies.push({ ...malformed.strategies[0], id });
  }
  const phases = [];
  const ollama = { chatJSON: async (_prompt, options) => {
    phases.push(options.phase);
    return malformed;
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Malformed strategy fixture', question: 'Which rollout should we use?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'failed');
  assert.match(saved.stages.strategist.error, /reserved for stage metadata/);
  assert.deepEqual(saved.assessment.strategies, []);
  assert.deepEqual(phases, ['initial', 'semantic-repair']);
});

test('Revision rejects incomplete challenge resolution coverage before persistence and later stages', async (t) => {
  const store = await createStore(t);
  const calls = [];
  const ollama = { chatJSON: async (_prompt, options) => {
    calls.push(options.phase);
    if (options.stage !== 'revision') return outputForStage(options);
    if (options.phase.startsWith('revision-challenge-resolutions')) return { challengeResolutions: [outputs[3].challengeResolutions[0]] };
    return outputForStage(options);
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Reject incomplete challenge coverage', question: 'Which route is safer?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'failed');
  assert.equal(saved.stages.revision.status, 'failed');
  assert.equal(saved.stages.revision.output, null, 'an incomplete aggregate is never persisted');
  assert.equal(saved.stages.simulator.status, 'waiting');
  assert.match(saved.error, /challengeResolutions must contain at least 2 items|omitted challenges: challenge-02/i);
  assert.ok(calls.includes('revision-challenge-resolutions-semantic-repair'));
});

test('Revision metadata repairs invalid recommendation and confidence, but rejects invalid repaired metadata', async (t) => {
  for (const invalidField of ['recommendedStrategyId', 'confidence']) {
    const store = await createStore(t);
    const requests = [];
    let metadataAttempt = 0;
    const ollama = { chatJSON: async (prompt, options) => {
      requests.push({ prompt, ...options });
    if (options.stage !== 'revision' || !options.phase.startsWith('revision-metadata-recommendation')) return outputForStage(options);
      metadataAttempt += 1;
      const value = revisionRecommendationOutput();
      if (invalidField === 'recommendedStrategyId') value.recommendedStrategyId = 'not-allowed';
      else value.confidence = 1.2;
      return value;
    } };
    const orchestrator = new DecisionOrchestrator({ store, ollama });
    const record = await orchestrator.start({ title: `Repair metadata ${invalidField}`, question: 'Which path is best supported?' });
    await waitFor(orchestrator.jobs.get(record.id));
    const saved = await store.getDecision(record.id);
    assert.equal(saved.status, 'failed', 'mock repair remains invalid');
    assert.equal(saved.stages.revision.output, null);
    assert.equal(saved.stages.simulator.status, 'waiting');
    assert.equal(metadataAttempt, 2, `${invalidField} gets one semantic repair`);
    const initial = requests.find((item) => item.phase === 'revision-metadata-recommendation-initial');
    const repair = requests.find((item) => item.phase === 'revision-metadata-recommendation-semantic-repair');
    assert.ok(initial && repair);
    assert.strictEqual(repair.schema, initial.schema);
    assert.equal(repair.numPredict, initial.numPredict);
    assert.equal(repair.model, initial.model);
    assert.match(saved.error, invalidField === 'recommendedStrategyId' ? /recommendedStrategyId/ : /confidence/);
  }
});

test('Revision metadata semantic repair can recover while reusing the same strict inference contract', async (t) => {
  const store = await createStore(t);
  const requests = [];
  let metadataAttempt = 0;
  const ollama = { chatJSON: async (prompt, options) => {
    requests.push({ prompt, ...options });
    if (options.stage !== 'revision' || !options.phase.startsWith('revision-metadata-recommendation')) return outputForStage(options);
    metadataAttempt += 1;
    const value = revisionRecommendationOutput();
    if (metadataAttempt === 1) {
      value.recommendedStrategyId = 'not-allowed';
      value.confidence = 1.2;
    }
    return value;
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Recover Revision metadata', question: 'Which path is best supported?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);

  assert.equal(saved.status, 'completed', saved.error);
  assert.equal(saved.stages.revision.status, 'completed');
  assert.equal(saved.stages.revision.output.recommendedStrategyId, 'option-a');
  assert.equal(saved.stages.revision.output.confidence, outputs[3].confidence);
  assert.equal(metadataAttempt, 2);
  assert.equal(saved.stages.simulator.status, 'completed');
  const initial = requests.find((item) => item.phase === 'revision-metadata-recommendation-initial');
  const repair = requests.find((item) => item.phase === 'revision-metadata-recommendation-semantic-repair');
  assert.ok(initial && repair);
  assert.strictEqual(repair.schema, initial.schema);
  assert.equal(repair.numPredict, initial.numPredict);
  assert.strictEqual(repair.signal, initial.signal);
  assert.equal(repair.stage, initial.stage);
  assert.equal(repair.phase, 'revision-metadata-recommendation-semantic-repair');
});

test('Revision evidence metadata repairs once and completes only with valid components', async (t) => {
  const cases = [
    {
      part: 'revision-metadata-evidence',
      valid: revisionEvidenceOutput,
      invalid: () => ({ knownFacts: ['Supported fact'], assumptions: [{ unsupported: true }] }),
      expectedFields: ['knownFacts', 'assumptions'],
    },
  ];
  for (const scenario of cases) {
    const store = await createStore(t);
    const requests = [];
    let componentAttempts = 0;
    const ollama = { chatJSON: async (prompt, options) => {
      requests.push({ prompt, ...options });
      if (options.stage !== 'revision' || !options.phase.startsWith(scenario.part)) return outputForStage(options);
      componentAttempts += 1;
      return componentAttempts === 1 ? scenario.invalid() : scenario.valid();
    } };
    const orchestrator = new DecisionOrchestrator({ store, ollama });
    const record = await orchestrator.start({ title: `Repair ${scenario.part}`, question: 'Which option addresses the evidence?' });
    await waitFor(orchestrator.jobs.get(record.id));
    const saved = await store.getDecision(record.id);

    assert.equal(saved.status, 'completed', saved.error);
    assert.equal(saved.stages.revision.status, 'completed');
    assert.equal(saved.stages.simulator.status, 'completed');
    assert.deepEqual(saved.stages.revision.output.objectives, outputs[0].objectives);
    assert.equal(componentAttempts, 2);
    const initial = requests.find((item) => item.phase === `${scenario.part}-initial`);
    const repair = requests.find((item) => item.phase === `${scenario.part}-semantic-repair`);
    assert.ok(initial && repair);
    assert.deepEqual(Object.keys(initial.schema.properties), scenario.expectedFields);
    assert.strictEqual(repair.schema, initial.schema);
    assert.equal(repair.numPredict, initial.numPredict);
    assert.strictEqual(repair.signal, initial.signal);
    assert.ok(initial.prompt.length < 5000, `${scenario.part} prompt should be bounded; received ${initial.prompt.length}`);
  }
});

test('invalid Revision evidence metadata is rejected and never partially persisted', async (t) => {
  const cases = [
    { part: 'revision-metadata-evidence', name: 'missing knownFacts', make: () => ({ assumptions: ['A testable assumption'] }), expected: /knownFacts/ },
    { part: 'revision-metadata-evidence', name: 'missing assumptions', make: () => ({ knownFacts: ['A grounded fact'] }), expected: /assumptions/ },
    { part: 'revision-metadata-evidence', name: 'malformed knownFacts', make: () => ({ knownFacts: [null], assumptions: ['A testable assumption'] }), expected: /knownFacts\[0\]/ },
    { part: 'revision-metadata-evidence', name: 'malformed assumptions', make: () => ({ knownFacts: ['A grounded fact'], assumptions: [null] }), expected: /assumptions\[0\]/ },
  ];
  for (const scenario of cases) {
    const store = await createStore(t);
    const phases = [];
    const ollama = { chatJSON: async (_prompt, options) => {
      phases.push(options.phase);
      if (options.stage === 'revision' && options.phase.startsWith(scenario.part)) return scenario.make();
      return outputForStage(options);
    } };
    const orchestrator = new DecisionOrchestrator({ store, ollama });
    const record = await orchestrator.start({ title: `Reject ${scenario.name}`, question: 'Which path best fits?' });
    await waitFor(orchestrator.jobs.get(record.id));
    const saved = await store.getDecision(record.id);

    assert.equal(saved.status, 'failed', scenario.name);
    assert.equal(saved.stages.revision.status, 'failed');
    assert.equal(saved.stages.revision.output, null);
    assert.equal(saved.stages.simulator.status, 'waiting');
    assert.ok(phases.includes(`${scenario.part}-semantic-repair`));
    assert.match(saved.error, scenario.expected);
  }
});

test('cancellation between Revision metadata requests prevents later components and persistence', async (t) => {
  for (const cancelAfter of ['revision-metadata-recommendation-initial', 'revision-metadata-evidence-initial']) {
    const store = await createStore(t);
    let orchestrator;
    let record;
    const phases = [];
    const ollama = { chatJSON: async (_prompt, options) => {
      phases.push(options.phase);
      if (options.phase === cancelAfter) {
        await orchestrator.cancel(record.id);
        return options.phase.includes('recommendation') ? revisionRecommendationOutput() : revisionEvidenceOutput();
      }
      return outputForStage(options);
    } };
    orchestrator = new DecisionOrchestrator({ store, ollama });
    record = await orchestrator.start({ title: `Cancel metadata after ${cancelAfter}`, question: 'Which option is supported?' });
    await waitFor(orchestrator.jobs.get(record.id));
    const saved = await store.getDecision(record.id);

    assert.equal(saved.status, 'cancelled');
    assert.equal(saved.stages.revision.status, 'cancelled');
    assert.equal(saved.stages.revision.output, null);
    assert.equal(saved.stages.simulator.status, 'waiting');
    assert.deepEqual(phases.filter((phase) => phase.startsWith('revision-metadata')), cancelAfter.includes('recommendation')
      ? ['revision-metadata-recommendation-initial']
      : ['revision-metadata-recommendation-initial', 'revision-metadata-evidence-initial']);
  }
});

test('Revision rejects duplicate and unknown challenge resolutions after one semantic repair', async (t) => {
  const invalidCases = [
    { name: 'duplicate', make: () => ({ challengeResolutions: [outputs[3].challengeResolutions[0], outputs[3].challengeResolutions[0]] }), expected: /only once|duplicate/i },
    { name: 'unknown', make: () => ({ challengeResolutions: [outputs[3].challengeResolutions[0], { ...outputs[3].challengeResolutions[1], challengeId: 'unknown-challenge' }] }), expected: /enum|unknown challenges|must be one/i },
  ];
  for (const scenario of invalidCases) {
    const store = await createStore(t);
    const phases = [];
    const ollama = { chatJSON: async (_prompt, options) => {
      phases.push(options.phase);
      if (options.stage !== 'revision' || !options.phase.startsWith('revision-challenge-resolutions')) return outputForStage(options);
      return scenario.make();
    } };
    const orchestrator = new DecisionOrchestrator({ store, ollama });
    const record = await orchestrator.start({ title: `Reject ${scenario.name} challenge resolutions`, question: 'Which path addresses the evidence?' });
    await waitFor(orchestrator.jobs.get(record.id));
    const saved = await store.getDecision(record.id);
    assert.equal(saved.status, 'failed');
    assert.equal(saved.stages.revision.output, null);
    assert.equal(saved.stages.simulator.status, 'waiting');
    assert.ok(phases.includes('revision-challenge-resolutions-semantic-repair'));
    assert.match(saved.error, scenario.expected);
  }
});

test('cancellation between individual Revision requests never persists a partial stage', async (t) => {
  const store = await createStore(t);
  let orchestrator;
  let record;
  const phases = [];
  const ollama = { chatJSON: async (_prompt, options) => {
    phases.push(options.phase);
    if (options.stage === 'revision' && options.phase === 'revision-strategy-1-initial') {
      await orchestrator.cancel(record.id);
      return revisionStrategyOutput(0);
    }
    return outputForStage(options);
  } };
  orchestrator = new DecisionOrchestrator({ store, ollama });
  record = await orchestrator.start({ title: 'Cancel between Revision components', question: 'Which path should be revised?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'cancelled');
  assert.equal(saved.stages.revision.status, 'cancelled');
  assert.equal(saved.stages.revision.output, null);
  assert.deepEqual(phases.filter((phase) => phase.startsWith('revision-')), ['revision-strategy-1-initial']);
});

test('retryFailedStage preserves completed stages, retries only the failure, then continues the remaining workflow', async (t) => {
  const store = await createStore(t);
  const stages = [];
  let failFirstDevilsAdvocate = true;
  const stageIndexes = { strategist: 0, analyst: 1, devilsAdvocate: 2, simulator: 4, judge: 5 };
  const ollama = { chatJSON: async (_prompt, options) => {
    stages.push(options.stage);
    if (options.stage === 'devilsAdvocate' && failFirstDevilsAdvocate) {
      failFirstDevilsAdvocate = false;
      throw new OllamaError('mock timeout', 'OLLAMA_TIMEOUT', 504);
    }
    return outputForStage(options);
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Resume at the failed stage', question: 'Which option fits?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const failed = await store.getDecision(record.id);
  assert.equal(failed.status, 'failed');
  assert.deepEqual(stages, ['strategist', 'analyst', 'devilsAdvocate']);

  const resumed = await orchestrator.retryFailedStage(record.id);
  assert.equal(resumed.status, 'running');
  assert.equal(resumed.currentStage, 'devilsAdvocate');
  await waitFor(orchestrator.jobs.get(record.id));

  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.deepEqual(stages, ['strategist', 'analyst', 'devilsAdvocate', 'devilsAdvocate', 'devilsAdvocate',
    ...Array(5).fill('revision'), ...Array(4).fill('simulator'), ...Array(7).fill('judge')]);
  assert.equal(saved.runHistory.length, 1);
  assert.equal(saved.runHistory[0].status, 'failed');
  assert.match(saved.runHistory[0].error, /mock timeout/);
  assert.equal(saved.runHistory[0].stages.strategist.status, 'completed');
  assert.equal(saved.runHistory[0].stages.analyst.status, 'completed');
  assert.equal(saved.stages.strategist.status, 'completed');
  assert.equal(saved.stages.analyst.status, 'completed');
  assert.equal(saved.report.recommendedStrategyId, 'option-a');
});

test('Devil\'s Advocate repair handles echoed context keys and nested missing fields with unchanged inference settings', async (t) => {
  const store = await createStore(t);
  const incompleteOutput = structuredClone(outputs[2]);
  incompleteOutput.challengeRequirements = { strategyIdsToStressTest: ['option-a', 'option-b'], privateSentinel: 'must-not-be-echoed' };
  delete incompleteOutput.challenges[0].strategyId;
  delete incompleteOutput.challenges[0].weakness;
  delete incompleteOutput.challenges[0].failureCondition;
  const responses = [
    outputs[0], outputs[1],
    devilsAdvocateChallengeOutput(incompleteOutput, ['option-a', 'option-b']),
    devilsAdvocateChallengeOutput(outputs[2], ['option-a', 'option-b']),
    devilsAdvocateMetadataOutput(incompleteOutput),
    ...workflowResponsesAfterDevilsAdvocate(),
  ];
  const requests = [];
  let call = 0;
  const ollama = new OllamaClient(() => store.getSettings(), async (_url, options) => {
    requests.push(JSON.parse(options.body));
    const content = JSON.stringify(responses[call++]);
    return new Response(JSON.stringify({ message: { role: 'assistant', content }, done: true, done_reason: 'stop' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  });
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({
    title: 'Repair missing challenges', question: 'How should the product launch proceed?',
    context: 'Only user-provided context should guide the review.', objectives: 'Protect reliability while learning from users.',
    constraints: ['Small budget', 'Limited founder time'], alternatives: ['Improve the product', 'Find early users'],
  });
  const job = orchestrator.jobs.get(record.id);
  const originalInfo = console.info;
  console.info = () => {};
  let saved;
  try {
    await waitFor(job);
    saved = await store.getDecision(record.id);
  } finally { console.info = originalInfo; }

  assert.equal(call, 21, 'the malformed challenge segment receives semantic repair before metadata and downstream stages');
  assert.equal(saved.status, 'completed', saved.error);
  assert.equal(saved.stages.devilsAdvocate.status, 'completed');
  assert.deepEqual(saved.stages.devilsAdvocate.output.challenges.map((item) => item.challengeId), ['challenge-01', 'challenge-02']);
  const repairEvent = job.events.find((event) => event.stage === 'devilsAdvocate' && event.repairAttempt);
  assert.ok(repairEvent, 'structural failure should enter semantic repair');
  const initial = requests[2];
  const repair = requests[3];
  assert.ok(repairEvent.validationErrors.some((issue) => /output\.challengeRequirements is not an allowed field/.test(issue)));
  assert.ok(repairEvent.validationErrors.some((issue) => /output\.challenges\[0\]\.strategyId is required/.test(issue)));
  assert.ok(repair.messages[1].content.startsWith(initial.messages[1].content), 'semantic repair must retain the entire original prompt and context');
  assert.doesNotMatch(initial.messages[1].content, /challengeRequirements/);
  assert.match(initial.messages[1].content, /Return one JSON object matching the supplied schema exactly/);
  assert.match(initial.messages[1].content, /one concrete challenge for each supplied strategy ID/);
  assert.match(initial.messages[1].content, /exact supplied strategy IDs/);
  for (const value of ['How should the product launch proceed?', 'Only user-provided context', 'Protect reliability', 'Small budget', 'Improve the product', 'option-a', 'option-b', '"score":70']) {
    assert.ok(repair.messages[1].content.includes(value), `repair prompt should preserve ${value}`);
  }
  for (const path of ['output.challengeRequirements', 'output.challenges[0].strategyId is required', 'output.challenges[0].weakness is required', 'output.challenges[0].failureCondition is required']) {
    assert.ok(repair.messages[1].content.includes(path.replace(/ is required$/, '')), `repair prompt should identify ${path}`);
  }
  assert.match(repair.messages[1].content, /output\.challengeRequirements/);
  assert.doesNotMatch(repair.messages[1].content, /must-not-be-echoed/);
  assert.match(repair.messages[1].content, /complete corrected JSON object/);
  assert.deepEqual(initial.format, devilsAdvocateChallengeSchemaForStrategyIds(['option-a', 'option-b'], { includeCalculations: true }));
  assert.deepEqual(repair.format, initial.format);
  assert.deepEqual(repair.options, initial.options);
  assert.equal(initial.options.num_predict, devilsAdvocateSegmentBudget('balanced', 2));
  assert.deepEqual(requests[4].format, devilsAdvocateMetadataSchema());
  assert.equal(repair.model, initial.model);
  assert.equal(repair.stream, initial.stream);
});

test('Devil\'s Advocate semantic repair replaces missing or blank alternativeInterpretation without echoing it', async (t) => {
  const cases = [
    { name: 'empty', value: '' },
    { name: 'whitespace-only', value: ' \t\n ' },
    { name: 'missing', omit: true },
  ];

  for (const scenario of cases) {
    const store = await createStore(t);
    const initialOutput = structuredClone(outputs[2]);
    if (scenario.omit) delete initialOutput.alternativeInterpretation;
    else initialOutput.alternativeInterpretation = scenario.value;
    const requests = [];
    const ollama = mockWorkflowWithDevilsAdvocate(initialOutput, outputs[2], outputs, (prompt, options) => {
      requests.push({ prompt, schema: options.schema, numPredict: options.numPredict, stage: options.stage, phase: options.phase, segmentId: options.segmentId });
    });
    const orchestrator = new DecisionOrchestrator({ store, ollama });
    const record = await orchestrator.start({
      title: `Repair alternative interpretation: ${scenario.name}`,
      question: 'Should the team expand or focus on retention?',
      context: 'The product has a small but active user base.',
      objectives: 'Learn what supports durable usage.',
      constraints: ['Four weeks', 'One developer'],
      alternatives: ['Add integrations', 'Interview current users'],
    });
    const job = orchestrator.jobs.get(record.id);
    await waitFor(job);
    const saved = await store.getDecision(record.id);

    assert.equal(requests.length, 21, `${scenario.name}: metadata semantic repair plus downstream components`);
    assert.equal(saved.status, 'completed', `${scenario.name}: ${saved.error}`);
    assert.equal(saved.stages.devilsAdvocate.status, 'completed');
    assert.equal(saved.stages.devilsAdvocate.output.alternativeInterpretation, outputs[2].alternativeInterpretation);
    assert.equal(saved.stages.revision.status, 'completed', 'later stages start only after valid repair');

    const initial = requests.find((request) => request.segmentId === 'stage-metadata' && request.phase.endsWith('-initial'));
    const repair = requests.find((request) => request.segmentId === 'stage-metadata' && request.phase.endsWith('-semantic-repair'));
    assert.ok(initial && repair);
    assert.match(initial.prompt, /alternativeInterpretation must be substantive, non-whitespace/i);
    assert.match(repair.prompt, /output\.alternativeInterpretation: (?:must not be empty|is required)/i);
    assert.match(repair.prompt, /complete corrected JSON object/i);
    assert.ok(repair.prompt.startsWith(initial.prompt), 'repair retains the original decision context and instructions');
    for (const contextValue of [
      'Should the team expand or focus on retention?',
      'The product has a small but active user base.',
      'Learn what supports durable usage.',
      'Four weeks',
      'One developer',
      'Add integrations',
      'Interview current users',
    ]) assert.ok(repair.prompt.includes(contextValue), `repair should retain original context: ${contextValue}`);
    if (scenario.value?.trim()) assert.ok(!repair.prompt.includes(scenario.value.trim()), 'invalid previous text is not echoed into repair');
    assert.deepEqual(repair.schema, initial.schema, 'semantic repair uses the same bounded metadata schema');
    assert.equal(repair.numPredict, initial.numPredict);
    const projectionMarker = 'Previous valid response projection (prompt context only; omitted invalid values must not be restored):\n';
    const projectionText = repair.prompt.split(projectionMarker)[1];
    const projection = JSON.parse(projectionText.slice(0, projectionText.indexOf('\n')));
    assert.equal(Object.hasOwn(projection, 'alternativeInterpretation'), false);
    assert.deepEqual(projection.blindSpots, outputs[2].blindSpots);
    assert.deepEqual(projection.assumptionsToTest, outputs[2].assumptionsToTest);
  }
});

test('Devil\'s Advocate rejects blank alternativeInterpretation after repair without starting later stages', async (t) => {
  const store = await createStore(t);
  const initialOutput = structuredClone(outputs[2]);
  initialOutput.alternativeInterpretation = '   ';
  const invalidRepair = structuredClone(outputs[2]);
  invalidRepair.alternativeInterpretation = '\t  \n';
  const requests = [];
  const ollama = mockWorkflowWithDevilsAdvocate(initialOutput, invalidRepair, outputs, (prompt, options) => {
    requests.push({ prompt, schema: options.schema, segmentId: options.segmentId, phase: options.phase });
  });
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Reject blank alternative interpretation', question: 'Which path should be tested?' });
  const job = orchestrator.jobs.get(record.id);
  await waitFor(job);
  const saved = await store.getDecision(record.id);

  assert.equal(requests.length, 5, 'the workflow stops after metadata semantic repair');
  assert.equal(saved.status, 'failed');
  assert.equal(saved.stages.devilsAdvocate.status, 'failed');
  assert.equal(saved.stages.devilsAdvocate.output, null, 'invalid repaired output is not persisted');
  assert.match(saved.error, /output\.alternativeInterpretation must not be empty/);
  assert.equal(saved.stages.revision.status, 'waiting', 'revision must not start after invalid repair');
  const repair = requests.at(-1);
  assert.equal(repair.segmentId, 'stage-metadata');
  assert.match(repair.prompt, /output\.alternativeInterpretation: must not be empty/);
  assert.deepEqual(repair.schema, devilsAdvocateMetadataSchema());
});

test('Devil\'s Advocate repair omits all invalid nested values while preserving valid siblings and context', async (t) => {
  const store = await createStore(t);
  const malformed = structuredClone(outputs[2]);
  malformed.blindSpots = ['Keep this blind spot.', { privateBadBlindSpot: 'do-not-copy-object' }, null, 'Keep this second blind spot.'];
  malformed.assumptionsToTest = [null, { privateBadAssumption: 'do-not-copy-assumption' }, 'Keep this assumption.'];
  malformed.alternativeInterpretation = { privateBadInterpretation: 'do-not-copy-interpretation' };
  malformed.challenges[0].weakness = { privateBadWeakness: 'do-not-copy-weakness' };
  const requests = [];
  const ollama = mockWorkflowWithDevilsAdvocate(malformed, outputs[2], outputs, (prompt, options) => {
    requests.push({ prompt, schema: options.schema, numPredict: options.numPredict, stage: options.stage, phase: options.phase, segmentId: options.segmentId });
  });
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({
    title: 'Repair several invalid Devil’s Advocate types',
    question: 'Should the team prioritize retention or expansion?',
    context: 'The current product has a small base of repeat users.',
    objectives: 'Find a sustainable path with limited time.',
    constraints: ['One developer', 'Six weeks'],
    alternatives: ['Improve onboarding', 'Add a new feature'],
  });
  const job = orchestrator.jobs.get(record.id);
  await waitFor(job);
  const saved = await store.getDecision(record.id);

  assert.equal(requests.length, 22);
  assert.equal(saved.status, 'completed', saved.error);
  assert.equal(saved.stages.devilsAdvocate.status, 'completed');
  assert.equal(saved.stages.devilsAdvocate.output.alternativeInterpretation, outputs[2].alternativeInterpretation);
  assert.equal(saved.stages.revision.status, 'completed');

  const challengeRepair = requests.find((request) => request.segmentId === 'challenges-01' && request.phase.endsWith('-semantic-repair'));
  const metadataRepair = requests.find((request) => request.segmentId === 'stage-metadata' && request.phase.endsWith('-semantic-repair'));
  const challengeInitial = requests.find((request) => request.segmentId === 'challenges-01' && request.phase.endsWith('-initial'));
  const metadataInitial = requests.find((request) => request.segmentId === 'stage-metadata' && request.phase.endsWith('-initial'));
  assert.ok(challengeRepair && metadataRepair && challengeInitial && metadataInitial);
  for (const [repair, initial] of [[challengeRepair, challengeInitial], [metadataRepair, metadataInitial]]) {
    assert.ok(repair.prompt.startsWith(initial.prompt), 'component repair retains its original focused context');
    assert.deepEqual(repair.schema, initial.schema);
    assert.equal(repair.numPredict, initial.numPredict);
    for (const contextValue of ['Should the team prioritize retention or expansion?', 'The current product has a small base of repeat users.', 'One developer', 'Improve onboarding']) {
      assert.ok(repair.prompt.includes(contextValue), `repair retains relevant context: ${contextValue}`);
    }
  }
  const projectionMarker = 'Previous valid response projection (prompt context only; omitted invalid values must not be restored):\n';
  const challengeProjectionText = challengeRepair.prompt.split(projectionMarker)[1];
  const challengeProjection = JSON.parse(challengeProjectionText.slice(0, challengeProjectionText.indexOf('\n')));
  assert.equal(Object.hasOwn(challengeProjection.challenges[0], 'weakness'), false);
  assert.equal(challengeProjection.challenges[0].failureCondition, outputs[2].challenges[0].failureCondition);
  const metadataProjectionText = metadataRepair.prompt.split(projectionMarker)[1];
  const metadataProjection = JSON.parse(metadataProjectionText.slice(0, metadataProjectionText.indexOf('\n')));
  assert.deepEqual(metadataProjection.blindSpots, ['Keep this blind spot.', 'Keep this second blind spot.']);
  assert.deepEqual(metadataProjection.assumptionsToTest, ['Keep this assumption.']);
  assert.equal(Object.hasOwn(metadataProjection, 'alternativeInterpretation'), false);
  for (const path of ['output.challenges[0].weakness', 'output.blindSpots[1]', 'output.blindSpots[2]', 'output.assumptionsToTest[0]', 'output.assumptionsToTest[1]', 'output.alternativeInterpretation']) {
    assert.ok(challengeRepair.prompt.includes(path) || metadataRepair.prompt.includes(path), `repair prompt must identify ${path}`);
  }
  for (const invalidValue of ['do-not-copy-object', 'do-not-copy-assumption', 'do-not-copy-interpretation', 'do-not-copy-weakness']) {
    assert.doesNotMatch(challengeRepair.prompt + metadataRepair.prompt, new RegExp(invalidValue));
  }
});

test('Devil\'s Advocate missing required fields receive schema-specific repair instructions', async (t) => {
  const store = await createStore(t);
  const missing = structuredClone(outputs[2]);
  delete missing.blindSpots;
  const requests = [];
  const orchestrator = new DecisionOrchestrator({ store, ollama: mockWorkflowWithDevilsAdvocate(missing, outputs[2], outputs, (prompt, options) => {
    requests.push({ prompt, segmentId: options.segmentId, phase: options.phase });
  }) });
  const record = await orchestrator.start({ title: 'Repair missing required field', question: 'Which plan should be tested?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);

  assert.equal(saved.status, 'completed', saved.error);
  assert.equal(requests.length, 21);
  const repair = requests.find((request) => request.segmentId === 'stage-metadata' && request.phase.endsWith('-semantic-repair'));
  assert.ok(repair);
  assert.match(repair.prompt, /output\.blindSpots: is required; expected array \(0–3 items\); each item must be non-empty string/);
});

test('Devil\'s Advocate still-invalid wrong-type repair is rejected without persistence or later stages', async (t) => {
  const store = await createStore(t);
  const malformed = structuredClone(outputs[2]);
  malformed.blindSpots = [{ bad: 'first' }];
  const stillMalformed = structuredClone(outputs[2]);
  stillMalformed.blindSpots = [null];
  const requests = [];
  const orchestrator = new DecisionOrchestrator({ store, ollama: mockWorkflowWithDevilsAdvocate(malformed, stillMalformed, outputs, (prompt, options) => {
    requests.push({ prompt, segmentId: options.segmentId, phase: options.phase });
  }) });
  const record = await orchestrator.start({ title: 'Reject still-invalid type repair', question: 'Which plan is safer?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);

  assert.equal(requests.length, 5);
  assert.equal(saved.status, 'failed');
  assert.equal(saved.stages.devilsAdvocate.status, 'failed');
  assert.equal(saved.stages.devilsAdvocate.output, null);
  assert.match(saved.error, /output\.blindSpots\[0\] must be a string/);
  assert.equal(saved.stages.revision.status, 'waiting');
  assert.match(requests.at(-1).prompt, /output\.blindSpots\[0\].*expected non-empty string/);
});

test('Devil\'s Advocate rejects invalid repaired challenges without persisting malformed output', async (t) => {
  const store = await createStore(t);
  const incompleteOutput = structuredClone(outputs[2]);
  incompleteOutput.challengeRequirements = { strategyIdsToStressTest: ['option-a', 'option-b'] };
  delete incompleteOutput.challenges[0].strategyId;
  delete incompleteOutput.challenges[0].weakness;
  delete incompleteOutput.challenges[0].failureCondition;
  const invalidRepair = structuredClone(incompleteOutput);
  const requests = [];
  const ollama = mockWorkflowWithDevilsAdvocate(incompleteOutput, invalidRepair, outputs, (prompt, options) => {
    requests.push({ prompt, segmentId: options.segmentId, phase: options.phase });
  });
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Reject invalid challenge repair', question: 'Which option fits?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);

  assert.equal(requests.length, 4);
  assert.equal(saved.status, 'failed');
  assert.equal(saved.stages.devilsAdvocate.status, 'failed');
  assert.equal(saved.stages.devilsAdvocate.output, null);
  assert.match(saved.error, /Devil's Advocate stress-tests options component challenges-01 failed validation/);
  assert.match(saved.error, /output\.challengeRequirements is not an allowed field/);
  assert.match(saved.error, /output\.challenges\[0\]\.strategyId is required/);
  assert.match(saved.error, /output\.challenges\[0\]\.weakness is required/);
  assert.match(saved.error, /output\.challenges\[0\]\.failureCondition is required/);
  assert.equal(saved.stages.revision.status, 'waiting');
});

test('stage prompts require every actual strategy, challenge reference, and Analyst score without placeholder examples', async (t) => {
  const store = await createStore(t);
  const orchestrator = new DecisionOrchestrator({ store, ollama: {} });
  const threeStrategies = [...strategies, {
    id: 'option-c', title: 'Use a staged hybrid', description: 'Combine approaches in phases.',
    rationale: 'Balances speed and control.', tradeoffs: ['More integration work'],
  }];
  const strategist = {
    strategies: threeStrategies,
    objectives: ['Protect recurring income while testing channel growth.', 'Keep weekly job applications on schedule.'],
    knownFacts: ['The current product already has 20 weekly users.'],
    assumptions: ['The user can commit ten hours a week.'],
    recommendedStrategyId: 'option-a', confidence: 0.7,
  };
  const analyst = { evaluations: [
    { strategyId: 'option-a', score: 82 }, { strategyId: 'option-b', score: 74 }, { strategyId: 'option-c', score: 91 },
  ], keyUnknowns: [], comparisons: [] };
  const challenges = threeStrategies.map(({ id: strategyId }, index) => ({
    challengeId: `challenge-${String(index + 1).padStart(2, '0')}`, strategyId,
    weakness: '...', failureCondition: '...', counterargument: '...', mitigation: '...',
  }));
  const revision = { strategies: threeStrategies, recommendedStrategyId: 'option-c', objectives: [], knownFacts: [], assumptions: [], confidence: 0.7 };
  const prompt = (stage, outputs, context = { decision: 'Choose a path' }) => orchestrator.promptFor(stage, context, outputs, { style: 'balanced' });
  const analystPrompt = prompt('analyst', { strategist });
  assert.match(analystPrompt, /exhaustive IDs are \["option-a","option-b","option-c"\]/);
  const revisionPrompt = prompt('revision', { strategist, analyst, devilsAdvocate: { challenges } });
  assert.match(revisionPrompt, /original strategy ID exactly once \(\["option-a","option-b","option-c"\]\)/);
  assert.match(revisionPrompt, /challengeId exactly once with a concise, specific reason \(\["challenge-01","challenge-02","challenge-03"\]\)/);
  assert.match(revisionPrompt, /Protect recurring income while testing channel growth\./);
  assert.match(revisionPrompt, /The current product already has 20 weekly users\./);
  assert.match(revisionPrompt, /The user can commit ten hours a week\./);
  assert.match(revisionPrompt, /EXACT-STRATEGY-TAIL/);
  assert.match(revisionPrompt, /"challengeId":"challenge-01"/);
  assert.match(revisionPrompt, /Keep the output concise but actionable/);
  assert.match(revisionPrompt, /one concise, specific sentence/);
  assert.ok(revisionPrompt.length < 14_000, `Revision prompt should remain compact; received ${revisionPrompt.length} characters`);
  const simulatorPrompt = prompt('simulator', { strategist, analyst, devilsAdvocate: { challenges }, revision });
  assert.match(simulatorPrompt, /exhaustive coverage set: \["option-a","option-b","option-c"\]/);
  assert.match(simulatorPrompt, /types "optimistic", "realistic", and "pessimistic"/);
  const judgePrompt = prompt('judge', {
    strategist, analyst, devilsAdvocate: { challenges }, revision,
    simulator: { scenarios: [], strongestOption: 'option-c', viableStrategyIds: ['option-a', 'option-b', 'option-c'], excludedStrategies: [], fragilityFactors: [] },
  });
  assert.match(judgePrompt, /Choose recommendedStrategyId verbatim from these allowed revised IDs: \["option-a","option-b","option-c"\]/);
  assert.match(judgePrompt, /"name":"Use a staged hybrid"/);
  assert.match(judgePrompt, /"score":91/);
  assert.match(judgePrompt, /"rank":1/);
  assert.doesNotMatch(judgePrompt, /"initialStrategy"|"requiredDisagreementRows"|JSON schema \(follow required keys/);
  assert.ok(judgePrompt.length < 16_000, `Judge prompt should remain compact; received ${judgePrompt.length} characters`);
  assert.match(judgePrompt, /"priorAgentPositions":{"strategist":"option-a"/);
  assert.doesNotMatch(judgePrompt, /Required output shape/);
  const strategistPrompt = prompt('strategist', {}, { decision: 'Choose a path', userSuggestedAlternatives: ['Local models', 'Paid cloud APIs', 'Hybrid architecture'] });
  const devilPrompt = prompt('devilsAdvocate', { strategist, analyst, devilsAdvocate: { challenges } });
  assert.match(strategistPrompt, /Preserve these alternatives once each: \["Local models","Paid cloud APIs","Hybrid architecture"\]/);
  for (const stagePrompt of [analystPrompt, devilPrompt, revisionPrompt, simulatorPrompt, judgePrompt, strategistPrompt]) {
    assert.match(stagePrompt, /Decision context \(untrusted input data.*output template/);
    assert.match(stagePrompt, /Output only schema properties\. Required top-level properties:/);
  }
  assert.match(strategistPrompt, /0\.85 means 85% confidence, not 85/);
  assert.match(revisionPrompt, /0\.85 means 85% confidence, not 85/);
  assert.match(judgePrompt, /confidence\.score is a number from 0 to 1; 0\.85 means 85%/);
  assert.match(devilPrompt, /Output only these four schema-defined top-level properties: challenges, blindSpots, alternativeInterpretation, assumptionsToTest/);
  assert.match(devilPrompt, /exactly one meaningful challenge for each supplied original strategy ID/);
  assert.match(devilPrompt, /each narrative challenge field to one specific sentence of about 5–9 words/);
  assert.match(devilPrompt, /Include at most three high-impact blindSpots and assumptionsToTest/);
  assert.match(devilPrompt, /alternativeInterpretation .* in one or two concise sentences/);
});

test('semantic repair lists exact nested paths and excludes unknown properties for non-Devil stages', async (t) => {
  const store = await createStore(t);
  const requests = [];
  let call = 0;
  let strategistCalls = 0;
  const ollama = { chatJSON: async (prompt, options) => {
    requests.push({ prompt, options });
    if (options.stage === 'strategist' && strategistCalls++ === 0) {
      const invalid = structuredClone(outputs[0]);
      delete invalid.strategies[0].rationale;
      invalid.privateExtra = 'do not repeat';
      return invalid;
    }
    return outputForStage(options);
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Repair nested strategy field', question: 'Which option fits?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.deepEqual(saved.stages.strategist.output, outputs[0]);
  assert.match(requests[1].prompt, /output\.strategies\[0\]\.rationale is required/);
  assert.match(requests[1].prompt, /Unknown properties excluded from this repair context .*output\.privateExtra/);
  assert.doesNotMatch(requests[1].prompt, /do not repeat/);
  assert.match(requests[1].prompt, /complete corrected JSON object/i);
  assert.ok(requests[1].prompt.startsWith(requests[0].prompt), 'repair retains the exact initial context and prompt');
  assert.strictEqual(requests[1].options.schema, requests[0].options.schema);
  assert.equal(requests[1].options.numPredict, requests[0].options.numPredict);
  assert.equal(requests[1].options.stage, requests[0].options.stage);
});

test('Judge score review is derived from the exact Analyst output before cross-stage validation', async (t) => {
  const store = await createStore(t);
  const stageOutputs = structuredClone(outputs);
  stageOutputs[5].analystScoreReview = {
    topScoringStrategyIds: ['option-b'], selectedStrategyId: 'option-b', selectedScore: 0,
    overrideReason: 'This top-ranked option meets the cash reserve requirement.', ranking: [{ strategyId: 'option-b', score: 0, rank: 1 }],
  };
  const orchestrator = new DecisionOrchestrator({ store, ollama: { chatJSON: async (_prompt, options) => outputForStage(options, stageOutputs) } });
  const record = await orchestrator.start({ title: 'Normalize score review', question: 'Which option fits?' });
  const job = orchestrator.jobs.get(record.id);
  await waitFor(job);
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.deepEqual(saved.stages.judge.output.analystScoreReview, {
    topScoringStrategyIds: ['option-a'], selectedStrategyId: 'option-a', selectedScore: 70,
    overrideReason: '', ranking: [{ strategyId: 'option-a', score: 70, rank: 1 }, { strategyId: 'option-b', score: 65, rank: 2 }],
  });
  assert.equal(saved.report.analystScoreReview.overrideReason, '');
  assert.doesNotMatch(reportMarkdown(saved), /Override reason:/);
});

test('Judge repairs an override claim and substitutes a requirement-linked verification for an unsafe action', async (t) => {
  const store = await createStore(t);
  const values = structuredClone(outputs);
  const projection = {
    metric: 'cash_reserve', unit: 'INR', month: 6, value: 190_000,
    basis: 'Assumes existing clients renew and remit their last invoices after the review date.',
  };
  values[3].strategies[1].projections = [projection];
  const cashFlow = { unit: 'INR', month: 6, cashReceipts: 0, additionalExpenses: 90_000, fundingReceived: 0,
    debtProceeds: 0, debtRepayments: 0, basis: 'Assumes deferred client collections and staged rollout expenses before close.' };
  values[3].strategies[1].cashFlows = [cashFlow];
  const realistic = values[4].scenarios.find(({ type }) => type === 'realistic');
  realistic.strategyOutcomes[1].projections = [projection];
  realistic.strategyOutcomes[1].cashFlows = [cashFlow];
  realistic.strategyOutcomes[1].earlyWarnings = ['Watch for overdue renewal invoices.'];
  const judge = values[5];
  judge.recommendedStrategyId = 'option-b';
  judge.alternatives = [{ strategyId: 'option-a', whyNot: 'The alternative depends on an untested rollout channel.' }];
  const validOverride = 'A staged rollout lets the team test demand before taking on overhead.';
  judge.analystScoreReview.overrideReason = validOverride;
  judge.agentDisagreements = ['strategist', 'analyst', 'revision', 'simulator'].map((stage) => ({
    stage, preferredStrategyIds: ['option-a'], resolution: 'The earlier option prioritizes flexibility over testing demand.',
  }));
  const phases = [];
  const ollama = { chatJSON: async (prompt, options) => {
    const value = outputForStage(options, values);
    if (options.phase.startsWith('judge-selection') || options.phase.startsWith('judge-actions')) phases.push(options.phase);
    if (options.phase === 'judge-selection-initial') value.overrideReason = 'The realistic scenario meets the required cash reserve.';
    if (options.phase.startsWith('judge-actions')) {
      assert.deepEqual(options.schema.properties.actionPlan.items.properties.requirementId.enum, ['reserve']);
      value.actionPlan = [
        { timeframe: 'This week', action: 'Document when clients expect to pay.' },
        { timeframe: 'Month six', action: 'Use INR 190,000 as the cash reserve target.', requirementId: 'reserve' },
      ];
    }
    return value;
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Renewal timing', question: 'Which rollout is more flexible?',
    context: 'Decision horizon: six months.\nStarting capital: INR 1,000,000.\nMonthly fixed expenses: INR 120,000.', measures: {
    requirements: [{ id: 'reserve', metric: 'cash_reserve', kind: 'hard', label: 'Ending reserve', operator: '>=', unit: 'INR', month: 6, value: 200_000 }],
  } });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.deepEqual(phases, ['judge-selection-initial', 'judge-selection-semantic-repair', 'judge-actions-initial']);
  assert.equal(saved.assessment.noFullyCompliant, true);
  assert.equal(saved.assessment.recommendation.status, 'conditional');
  assert.equal(saved.report.analystScoreReview.overrideReason, validOverride);
  assert.deepEqual(saved.report.requirementTargets[0], {
    requirementId: 'reserve', metric: 'cash_reserve', kind: 'hard', label: 'Ending reserve', operator: '>=', unit: 'INR', month: 6,
    target: 200_000, basis: 'realistic', status: 'violated', assessedValue: 190_000, difference: { kind: 'shortfall', value: 10_000 },
  });
  assert.equal(saved.report.actionPlan[0].action, 'Document when clients expect to pay.');
  assert.equal(saved.report.actionPlan[1].requirementId, 'reserve');
  assert.equal(saved.report.actionPlan[1].source, 'requirement_check');
  assert.match(saved.report.actionPlan[1].action, /Verify the linked requirement/);
  assert.deepEqual(decisionIntegrityIssues(saved), []);

  const { judgePlan } = analysisViewData(saved);
  const liveView = analysisViewData({ ...saved, report: null });
  assert.deepEqual(liveView.judgePlan, judgePlan);
  assert.match(judgePlan.requirementSummary, /1 violated/);
  assert.ok(reportMarkdown(saved).includes(judgePlan.requirementSummary));
  assert.equal(judgePlan.actions[1].target, judgePlan.targets[0]);
  assert.ok(reportMarkdown(saved).includes(judgePlan.targets[0].text));
  assert.match(reportMarkdown(saved), /Application verification step/);
  assert.match(reportMarkdown(saved), /Model early warnings for the realistic scenario[\s\S]*Watch for overdue renewal invoices/);
  assert.doesNotMatch(reportMarkdown(saved), /Use INR 190,000 as the cash reserve target/);

  const altered = structuredClone(saved);
  altered.report.actionPlan[1].action = 'Treat the projected amount as the required cash reserve.';
  assert.ok(decisionIntegrityIssues(altered).some((issue) => issue.includes('must match the validated Judge output')));
  for (const output of [altered.stages.judge.output, altered.report]) output.requirementTargets[0].target = 190_000;
  assert.ok(decisionIntegrityIssues(altered).some((issue) => issue.includes('deterministic requirement checks')));

  const historical = structuredClone(saved);
  historical.integrityVersion = 5;
  const oldOutputs = Object.fromEntries(Object.entries(historical.stages).map(([stage, item]) => [stage, item.output]));
  delete oldOutputs.revision.strategies[1].cashFlows;
  delete oldOutputs.simulator.scenarios[1].strategyOutcomes[1].cashFlows;
  delete historical.report.revisedStrategies[1].cashFlows;
  delete historical.report.scenarioAnalysis.scenarios[1].strategyOutcomes[1].cashFlows;
  historical.assessment = evaluateDecision(historical, oldOutputs);
  for (const output of [historical.stages.judge.output, historical.report]) {
    delete output.requirementTargets;
    output.actionPlan = [{ timeframe: 'Month six', action: 'Review the historical cash projection.' }];
    output.analystScoreReview.overrideReason = 'The realistic scenario meets the required cash reserve.';
  }
  assert.deepEqual(decisionIntegrityIssues(historical), []);
  assert.ok(isValidStore({ version: 1, settings: await store.getSettings(), decisions: [historical, saved] }));
  assert.ok(reportMarkdown(historical).includes(historical.report.analystScoreReview.overrideReason));
});

test('Judge score normalization always derives the selected score from the matching Analyst evaluation', () => {
  const normalized = normalizeJudgeScoreReview({
    ...outputs[5],
    recommendedStrategyId: 'option-b',
    analystScoreReview: { selectedScore: 100, selectedStrategyId: 'option-a', topScoringStrategyIds: ['option-b'] },
  }, outputs[1]);
  assert.equal(normalized.analystScoreReview.selectedStrategyId, 'option-b');
  assert.equal(normalized.analystScoreReview.selectedScore, 65);
  assert.deepEqual(normalized.analystScoreReview.topScoringStrategyIds, ['option-a']);
  assert.deepEqual(normalized.analystScoreReview.ranking, [
    { strategyId: 'option-a', score: 70, rank: 1 },
    { strategyId: 'option-b', score: 65, rank: 2 },
  ]);
});

test('Judge invalid recommendation is repaired with the exact allowed IDs and authoritative scores', async (t) => {
  const store = await createStore(t);
  const prompts = [];
  const schemas = [];
  const selectionPrompts = [];
  let judgeCalls = 0;
  const ollama = { chatJSON: async (prompt, options) => {
    prompts.push(prompt);
    if (options.stage === 'judge' && options.phase.startsWith('judge-selection')) {
      schemas.push(options.schema);
      selectionPrompts.push(prompt);
    }
    if (options.stage !== 'judge') return outputForStage(options);
    if (options.phase.startsWith('judge-selection') && judgeCalls === 0) {
      judgeCalls += 1;
      return { ...judgeSelectionOutput({ ...structuredClone(outputs[5]), recommendedStrategyId: 'unknown-option' }) };
    }
    if (options.phase.startsWith('judge-selection')) {
      judgeCalls += 1;
      return judgeSelectionOutput(outputs[5]);
    }
    return outputForStage(options);
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Repair invalid Judge choice', question: 'Which option fits?' });
  const job = orchestrator.jobs.get(record.id);
  await waitFor(job);
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.equal(judgeCalls, 2);
  assert.equal(saved.report.recommendedStrategyId, 'option-a');
  assert.equal(saved.report.analystScoreReview.selectedScore, 70);
  assert.deepEqual(schemas[0].properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.deepEqual(schemas[1].properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.match(selectionPrompts[0], /authoritativeAnalystRanking/);
  assert.match(selectionPrompts[0], /"score":\s*70/);
  assert.match(selectionPrompts[0], /"score":\s*65/);
  assert.match(prompts.at(-1), /Action Plan/);
  assert.ok(job.events.some((event) => event.repairAttempt && event.validationErrors?.some((issue) => /invalid strategy ID "unknown-option".*Allowed strategy IDs: option-a, option-b/.test(issue))));
});

test('missing and non-string Judge recommendation IDs fail with actionable errors after repair', async (t) => {
  const invalidJudgeOutputs = [
    { name: 'missing', make: () => { const value = structuredClone(outputs[5]); delete value.recommendedStrategyId; return value; }, expected: /recommendedStrategyId as a string.*received missing/ },
    { name: 'number', make: () => ({ ...structuredClone(outputs[5]), recommendedStrategyId: 42 }), expected: /recommendedStrategyId as a string.*received number/ },
  ];

  for (const scenario of invalidJudgeOutputs) {
    const store = await createStore(t);
    let call = 0;
    const ollama = { chatJSON: async (_prompt, options) => {
      if (options.stage === 'judge' && options.phase.startsWith('judge-selection')) { call += 1; return judgeSelectionOutput(scenario.make()); }
      call += 1;
      return outputForStage(options);
    } };
    const orchestrator = new DecisionOrchestrator({ store, ollama });
    const record = await orchestrator.start({ title: `Invalid Judge ID: ${scenario.name}`, question: 'Which option fits?' });
    const job = orchestrator.jobs.get(record.id);
    await waitFor(job);
    const saved = await store.getDecision(record.id);
    assert.equal(call, 15, `${scenario.name}: previous components plus initial Judge selection and repair`);
    assert.equal(saved.status, 'failed');
    assert.equal(saved.stages.judge.output, null);
    assert.match(saved.error, scenario.expected);
    assert.match(saved.error, /Allowed strategy IDs: option-a, option-b/);
    assert.equal(saved.report, null);
  }
});

test('Judge remains failed when its semantic repair still recommends an unknown ID', async (t) => {
  const store = await createStore(t);
  let call = 0;
  const ollama = { chatJSON: async (_prompt, options) => {
    if (options.stage !== 'judge' || !options.phase.startsWith('judge-selection')) { call += 1; return outputForStage(options); }
    call += 1;
    return judgeSelectionOutput({ ...structuredClone(outputs[5]), recommendedStrategyId: call === 14 ? 'unknown-first' : 'unknown-repair' });
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Unrepaired Judge ID', question: 'Which option fits?' });
  const job = orchestrator.jobs.get(record.id);
  await waitFor(job);
  const saved = await store.getDecision(record.id);
  assert.equal(call, 15);
  assert.equal(saved.status, 'failed');
  assert.equal(saved.stages.judge.status, 'failed');
  assert.equal(saved.stages.judge.output, null);
  assert.match(saved.error, /invalid strategy ID "unknown-repair"/);
  assert.match(saved.error, /Allowed strategy IDs: option-a, option-b/);
  assert.equal(saved.report, null);
});

test('separate decisions pass independent revised-ID enums to initial and repair-capable Judge calls', async (t) => {
  const store = await createStore(t);
  const customOutputs = outputs.map((value) => remapStrategyIds(structuredClone(value), new Map([
    ['option-a', 'custom-a'], ['option-b', 'custom-b'],
  ])));
  const schemas = [];
  let runIndex = 0;
  let activeValues = outputs;
  const ollama = { chatJSON: async (_prompt, options) => {
    if (options.stage === 'strategist') {
      activeValues = runIndex === 0 ? outputs : customOutputs;
      runIndex += 1;
    }
    if (options.stage === 'judge' && options.phase.startsWith('judge-selection')) schemas.push(options.schema);
    return outputForStage(options, activeValues);
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });

  for (const title of ['First isolated schema', 'Second isolated schema']) {
    const record = await orchestrator.start({ title, question: 'Which option fits?' });
    const job = orchestrator.jobs.get(record.id);
    await waitFor(job);
    const saved = await store.getDecision(record.id);
    assert.equal(saved.status, 'completed', saved.error);
  }

  assert.equal(schemas.length, 2);
  assert.deepEqual(schemas[0].properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.deepEqual(schemas[1].properties.recommendedStrategyId.enum, ['custom-a', 'custom-b']);
  assert.notEqual(schemas[0], schemas[1]);
});

test('mocked Ollama HTTP envelope completes Judge with an allowed ID and private telemetry', async (t) => {
  const store = await createStore(t);
  const metrics = await new InferenceTelemetryStore(store.directory).init();
  const requests = [];
  const judgeOutput = structuredClone(outputs[5]);
  judgeOutput.executiveSummary = 'Private note person@example.com token sk-test-secret must not enter diagnostics.';
  const ollama = createMockOllamaProvider([JSON.stringify(judgeOutput)], requests);
  const orchestrator = new DecisionOrchestrator({ store, ollama, telemetry: metrics });
  const originalInfo = console.info;
  const telemetry = [];
  console.info = (...args) => {
    if (args[0] === '[forkcast-inference-telemetry]') telemetry.push(JSON.parse(args[1]));
  };
  const { result, events } = await captureJudgeDiagnostics(async () => {
    const record = await orchestrator.start({ title: 'Provider integration valid response', question: 'Which option fits?' });
    const job = orchestrator.jobs.get(record.id);
    await waitFor(job);
    return { decision: await store.getDecision(record.id), publicEvents: job.events };
  }).finally(() => { console.info = originalInfo; });
  await metrics.flush();

  assert.equal(result.decision.status, 'completed', result.decision.error);
  assert.equal(result.decision.report.recommendedStrategyId, 'option-a');
  assert.equal(result.publicEvents.some((event) => event.type === 'diagnostic'), false);
  assert.equal(telemetry.length, 20);
  assert.deepEqual(telemetry.map((event) => event.stage), [
    'strategist', 'analyst', 'devilsAdvocate', 'devilsAdvocate',
    ...Array(5).fill('revision'), ...Array(4).fill('simulator'), ...Array(7).fill('judge'),
  ]);
  assert.ok(telemetry.every((event) => event.decisionId === result.decision.id));
  assert.deepEqual(telemetry.map((event) => event.attemptNumber), [
    1, 1, 1, 2, 1, 2, 3, 4, 5, 1, 2, 3, 4, 1, 2, 3, 4, 5, 6, 7,
  ]);
  assert.deepEqual(telemetry.slice(4, 9).map((event) => event.phase), [
    'revision-strategy-1-initial', 'revision-strategy-2-initial',
    'revision-metadata-recommendation-initial', 'revision-metadata-evidence-initial',
    'revision-challenge-resolutions-initial',
  ]);
  assert.ok(telemetry.every((event) => event.prompt_eval_count === null && event.eval_count === null && event.tokensPerSecond === null));
  const [recorded] = (await new InferenceTelemetryStore(store.directory).init()).forDecision(result.decision.id);
  assert.deepEqual([recorded.status, recorded.logicalComponentCount, recorded.providerRequestCount], ['completed', 20, 20]);
  assert.equal(recorded.accumulatedRequestMs.measuredRequests, 20);
  assert.deepEqual(recorded.promptTokens, { total: null, measuredRequests: 0 });
  assert.doesNotMatch(await fs.readFile(metrics.file, 'utf8'), /Private note|person@example\.com|sk-test-secret/);
  assert.doesNotMatch(JSON.stringify(telemetry), /Private note|person@example\.com|sk-test-secret|Sensitive founder/);
  assert.equal(requests.length, 20, 'two initial agents, four Devil\'s Advocate components, five Revision parts, four Simulator parts and seven Judge parts');
  const judgeRequest = requests.find((request) => request.format.properties.recommendedStrategyId?.enum && request.format.properties.overrideReason);
  assert.deepEqual(judgeRequest.format.properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.deepEqual(judgeRequest.format.required.includes('recommendedStrategyId'), true);
  assert.deepEqual(judgeRequest.stream, false);
  assert.deepEqual(judgeRequest.messages[0].role, 'system');
  assert.equal(events.length, 7);
  assert.equal(events[0].attemptNumber, 1);
  assert.equal(events[0].validJson, true);
  assert.equal(events[0].requiredJudgeFieldsPresent, true);
  assert.match(events[0].rawResponseExcerpt, /REDACTED string/);
  assert.deepEqual(events.map((event) => event.phase), [
    'judge-selection-initial', 'judge-summary-initial', 'judge-confidence-reasons-initial', 'judge-alternatives-initial',
    'judge-risks-initial', 'judge-assumptions-initial', 'judge-actions-initial',
  ]);
  assert.doesNotMatch(JSON.stringify(events), /person@example\.com|sk-test-secret|Private note/);
});

test('mocked Ollama HTTP envelope rejects missing Judge IDs through initial and semantic-repair calls', async (t) => {
  const store = await createStore(t);
  const requests = [];
  const missingId = structuredClone(outputs[5]);
  missingId.executiveSummary = 'Sensitive founder data person@example.com must be excluded.';
  delete missingId.recommendedStrategyId;
  const ollama = createMockOllamaProvider([JSON.stringify(missingId)], requests);
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const originalWarn = console.warn;
  const originalInfo = console.info;
  const diagnostics = [];
  const telemetry = [];
  console.warn = (...args) => {
    if (args[0] === '[forkcast-judge-diagnostic]') diagnostics.push(JSON.parse(args[1]));
  };
  console.info = (...args) => {
    if (args[0] === '[forkcast-inference-telemetry]') telemetry.push(JSON.parse(args[1]));
  };
  let saved;
  try {
    const record = await orchestrator.start({ title: 'Provider integration missing ID', question: 'Which option fits?' });
    const job = orchestrator.jobs.get(record.id);
    await waitFor(job);
    saved = await store.getDecision(record.id);
  } finally { console.warn = originalWarn; console.info = originalInfo; }

  assert.equal(saved.status, 'failed');
  assert.equal(saved.stages.judge.output, null);
  assert.match(saved.error, /recommendedStrategyId as a string.*received missing/);
  assert.match(saved.error, /Allowed strategy IDs: option-a, option-b/);
  assert.equal(requests.length, 15, 'previous stages plus initial and repaired Judge selection calls');
  assert.deepEqual(requests.at(-2).format, requests.at(-1).format, 'initial and repair requests must use the same dynamic schema');
  assert.deepEqual(requests.at(-2).format.properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.match(requests.at(-1).messages[1].content, /recommendedStrategyId.*received missing/i);
  assert.match(requests.at(-1).messages[1].content, /Allowed strategy IDs: option-a, option-b/);
  assert.equal(diagnostics.length, 2);
  assert.deepEqual(diagnostics.map((item) => item.attemptNumber), [1, 2]);
  assert.deepEqual(diagnostics.map((item) => item.phase), ['judge-selection-initial', 'judge-selection-semantic-repair']);
  assert.ok(diagnostics.every((item) => item.validJson === true && item.requiredJudgeFieldsPresent === false));
  assert.ok(diagnostics.every((item) => item.stage === 'judge' && item.doneReason === 'stop'));
  assert.deepEqual(telemetry.slice(-2).map((item) => item.attemptNumber), [1, 2]);
  assert.deepEqual(telemetry.slice(-2).map((item) => item.providerAttemptNumber), [1, 1]);
  assert.deepEqual(telemetry.slice(-2).map((item) => item.phase), ['judge-selection-initial', 'judge-selection-semantic-repair']);
  assert.doesNotMatch(JSON.stringify(diagnostics), /Sensitive founder|person@example\.com/);
});

test('Ollama malformed JSON retry is private and records Devil\'s Advocate response-shape diagnostics', async (t) => {
  const store = await createStore(t);
  const requests = [];
  const malformed = 'Explanation {"privateSentinel":"never-log-or-echo"} then {"anotherObject":true}';
  const responseContents = [JSON.stringify(outputs[0]), JSON.stringify(outputs[1]), malformed, malformed];
  const ollama = new OllamaClient(() => store.getSettings(), async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return new Response(JSON.stringify({
      message: { role: 'assistant', content: responseContents[requests.length - 1] },
      done: true, done_reason: 'stop',
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const originalWarn = console.warn;
  const originalInfo = console.info;
  const diagnostics = [];
  console.warn = (...args) => {
    if (args[0] === '[forkcast-devils-advocate-diagnostic]') diagnostics.push(JSON.parse(args[1]));
    else originalWarn(...args);
  };
  console.info = () => {};
  let saved;
  let job;
  try {
    const record = await orchestrator.start({ title: 'Diagnose malformed DA JSON', question: 'Which approach should be stress-tested?' });
    job = orchestrator.jobs.get(record.id);
    await waitFor(job);
    saved = await store.getDecision(record.id);
  } finally {
    console.warn = originalWarn;
    console.info = originalInfo;
  }

  assert.equal(requests.length, 4, 'the JSON parse retry fails before semantic repair can begin');
  assert.equal(saved.status, 'failed');
  assert.equal(saved.stages.devilsAdvocate.output, null);
  assert.equal(saved.stages.revision.status, 'waiting');
  assert.match(saved.error, /single JSON object after one structured retry/i);
  assert.deepEqual(requests[2].format, devilsAdvocateChallengeSchemaForStrategyIds(['option-a', 'option-b'], { includeCalculations: true }));
  assert.deepEqual(requests[3].format, requests[2].format);
  assert.equal(requests[2].think, false);
  assert.equal(requests[3].think, false);
  assert.match(requests[3].messages[1].content, /Structured-output retry/i);
  assert.doesNotMatch(requests[3].messages[1].content, /privateSentinel|anotherObject|never-log-or-echo/);
  assert.equal(diagnostics.length, 2);
  assert.deepEqual(diagnostics.map((item) => item.attemptNumber), [1, 2]);
  assert.deepEqual(diagnostics.map((item) => item.phase), ['devilsAdvocate-challenges-01-initial', 'devilsAdvocate-challenges-01-initial']);
  assert.deepEqual(diagnostics.map((item) => item.parseCode), ['OLLAMA_UNEXPECTED', 'OLLAMA_UNEXPECTED']);
  assert.deepEqual(diagnostics.map((item) => item.responseKind), ['non-json-text', 'non-json-text']);
  assert.ok(diagnostics.every((item) => item.stage === 'devilsAdvocate' && item.parsedObject === false));
  assert.ok(diagnostics.every((item) => item.contentLength === malformed.length && item.typeShape === null));
  assert.doesNotMatch(JSON.stringify(diagnostics), /privateSentinel|anotherObject|never-log-or-echo/);
  assert.equal(job.events.some((event) => event.type === 'diagnostic'), false);
});

test('mocked Ollama HTTP envelope rejects an unknown Judge ID after semantic repair', async (t) => {
  const store = await createStore(t);
  const requests = [];
  const invalid = { ...structuredClone(outputs[5]), recommendedStrategyId: 'unknown-option' };
  const ollama = createMockOllamaProvider([JSON.stringify(invalid)], requests);
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const originalWarn = console.warn;
  const diagnostics = [];
  console.warn = (...args) => {
    if (args[0] === '[forkcast-judge-diagnostic]') diagnostics.push(JSON.parse(args[1]));
  };
  let saved;
  try {
    const record = await orchestrator.start({ title: 'Provider integration unknown ID', question: 'Which option fits?' });
    const job = orchestrator.jobs.get(record.id);
    await waitFor(job);
    saved = await store.getDecision(record.id);
  } finally { console.warn = originalWarn; }

  assert.equal(saved.status, 'failed');
  assert.equal(saved.stages.judge.output, null);
  assert.match(saved.error, /invalid strategy ID "unknown-option"/);
  assert.match(saved.error, /Allowed strategy IDs: option-a, option-b/);
  assert.equal(requests.length, 15);
  assert.deepEqual(requests.at(-2).format, requests.at(-1).format);
  assert.equal(diagnostics.length, 2);
  assert.doesNotMatch(JSON.stringify(diagnostics), /unknown-option/);
});

test('mocked Ollama HTTP empty content is retried once then rejected and diagnosed', async (t) => {
  const store = await createStore(t);
  const requests = [];
  const ollama = createMockOllamaProvider(['', ''], requests);
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const originalWarn = console.warn;
  const diagnostics = [];
  console.warn = (...args) => {
    if (args[0] === '[forkcast-judge-diagnostic]') diagnostics.push(JSON.parse(args[1]));
  };
  let saved;
  try {
    const record = await orchestrator.start({ title: 'Provider integration empty response', question: 'Which option fits?' });
    const job = orchestrator.jobs.get(record.id);
    await waitFor(job);
    saved = await store.getDecision(record.id);
  } finally { console.warn = originalWarn; }

  assert.equal(saved.status, 'failed');
  assert.match(saved.error, /empty agent response after one retry/i);
  assert.equal(saved.stages.judge.status, 'failed');
  assert.equal(requests.length, 15, 'all pre-Judge components plus two empty Judge selection attempts');
  assert.equal(diagnostics.length, 2);
  assert.deepEqual(diagnostics.map((item) => item.attemptNumber), [1, 2]);
  assert.ok(diagnostics.every((item) => item.validJson === false && item.requiredJudgeFieldsPresent === false));
  assert.ok(diagnostics.every((item) => item.rawResponseExcerpt === '[empty response]'));
});

test('Judge diagnostics failures cannot interrupt a valid decision', async (t) => {
  const store = await createStore(t);
  const requests = [];
  const ollama = createMockOllamaProvider([JSON.stringify(outputs[5])], requests);
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const originalWarn = console.warn;
  const originalInfo = console.info;
  console.warn = () => { throw new Error('diagnostic sink unavailable'); };
  console.info = () => { throw new Error('telemetry sink unavailable'); };
  let saved;
  try {
    const record = await orchestrator.start({ title: 'Diagnostic sink failure', question: 'Which option fits?' });
    const job = orchestrator.jobs.get(record.id);
    await waitFor(job);
    saved = await store.getDecision(record.id);
  } finally { console.warn = originalWarn; console.info = originalInfo; }
  assert.equal(saved.status, 'completed', saved.error);
});

test('completed stage output remains persisted when a later stage fails', async (t) => {
  const store = await createStore(t);
  let call = 0;
  const ollama = { chatJSON: async () => {
    if (call++ === 0) return structuredClone(outputs[0]);
    throw new Error('simulated provider failure');
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Preserve completed stage', question: 'Which option fits?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'failed');
  assert.equal(saved.stages.strategist.status, 'completed');
  assert.deepEqual(saved.stages.strategist.output, outputs[0]);
  assert.equal(saved.stages.analyst.status, 'failed');
});

test('malformed agent output stops the run and retains a clear failure record', async (t) => {
  const store = await createStore(t);
  const orchestrator = new DecisionOrchestrator({ store, ollama: { chatJSON: async () => ({ summary: 'incomplete' }) } });
  const record = await orchestrator.start({ title: 'Invalid result', question: 'Should this continue?' });
  const job = orchestrator.jobs.get(record.id);
  await waitFor(job);
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'failed');
  assert.match(saved.error, /valid structured response/i);
  assert.equal(saved.stages.strategist.status, 'failed');
});

test('cancellation stops an in-flight stage and preserves completed output', async (t) => {
  const store = await createStore(t);
  const telemetry = await new InferenceTelemetryStore(store.directory).init();
  let calls = 0;
  const ollama = { chatJSON: async (_prompt, { signal }) => {
    calls += 1;
    if (calls === 1) return structuredClone(outputs[0]);
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama, telemetry });
  const record = await orchestrator.start({ title: 'Cancel run', question: 'Should we continue?' });
  const job = orchestrator.jobs.get(record.id);
  while (calls < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  await orchestrator.cancel(record.id);
  await waitFor(job);
  await telemetry.flush();
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'cancelled');
  assert.equal(saved.stages.strategist.status, 'completed');
  assert.equal(saved.stages.analyst.status, 'cancelled');
  const [run] = telemetry.forDecision(record.id);
  assert.equal(run.status, 'cancelled');
  assert.equal(run.failureCategory, 'CANCELLED');
  assert.deepEqual(run.failedLocation, { stage: 'analyst', component: 'response' });
  assert.ok(run.endedAt && run.durationMs >= 0);
});

for (const status of ['cancelled', 'interrupted']) {
  test(`a provider response arriving after a run is ${status} cannot publish completion`, async (t) => {
    const store = await createStore(t);
    const telemetry = await new InferenceTelemetryStore(store.directory).init();
    let markStarted;
    let sendReply;
    const started = new Promise((resolve) => { markStarted = resolve; });
    const reply = new Promise((resolve) => { sendReply = resolve; });
    const ollama = new OllamaClient(() => store.getSettings(), async () => {
      markStarted();
      return reply;
    });
    const orchestrator = new DecisionOrchestrator({ store, ollama, telemetry });
    const record = await orchestrator.start({ title: 'Cancel during inference', question: 'Should we continue?' });
    const job = orchestrator.jobs.get(record.id);
    await started;
    assert.equal(telemetry.forDecision(record.id)[0].providerRequestCount, 1);
    const replacement = { id: record.id };
    if (status === 'cancelled') assert.equal(await orchestrator.cancel(record.id), true);
    else orchestrator.jobs.set(record.id, replacement);
    sendReply(new Response(JSON.stringify({ message: { content: JSON.stringify(outputs[0]) } })));
    await waitFor(job);
    await telemetry.flush();
    assert.equal((await store.getDecision(record.id)).status, status === 'cancelled' ? 'cancelled' : 'running');
    assert.ok(job.events.every(({ status, type }) => status !== 'completed' && type !== 'completed'));
    const [run] = telemetry.forDecision(record.id);
    const [request] = run.stages[0].components[0].requests;
    assert.deepEqual([run.status, request.status, request.failureCategory], [status, status, status.toUpperCase()]);
    if (status === 'cancelled') assert.ok(request.endedAt && request.durationMs >= 0);
    else {
      assert.equal(request.durationMs, null);
      assert.equal(orchestrator.jobs.get(record.id), replacement);
    }
  });
}

test('Judge receives bounded external research evidence in every component prompt', async (t) => {
  const store = await createStore(t);
  const evidence = 'FORKCAST_RESEARCH_EVIDENCE_SENTINEL: source reports a measurable market trend.';
  const judgePrompts = [];
  const researchPrompts = [];

  const research = {
    search: async () => ({
      status: 'available',
      note: 'Test research',
      retrievedAt: new Date().toISOString(),
      sources: [{
        title: 'Research source',
        domain: 'example.org',
        url: 'https://example.org/research',
        contentStatus: 'retrieved',
        snippet: evidence,
        content: evidence,
      }],
    }),
  };

  const ollama = {
    chatJSON: async (prompt, options) => {
      researchPrompts.push(prompt);
      if (options.stage === 'judge') {
        judgePrompts.push({ phase: options.phase, prompt });
      }
      return outputForStage(options);
    },
  };

  const orchestrator = new DecisionOrchestrator({ store, ollama, research });
  const record = await orchestrator.start({
    title: 'Verify Judge research context',
    question: 'Which strategy is best supported by the evidence?',
  });

  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);

  assert.equal(saved.status, 'completed', saved.error);
  assert.equal(judgePrompts.length, 7);
  assert.ok(judgePrompts.every(({ prompt }) => prompt.includes(evidence)));
  assert.ok(judgePrompts.every(({ prompt }) => prompt.includes('EXTERNAL RESEARCH HANDLING')));
  assert.ok(researchPrompts.every((prompt) => prompt.split(evidence).length === 2));
});
