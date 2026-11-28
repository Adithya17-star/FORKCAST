import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../backend/store.js';
import { DecisionOrchestrator, normalizeJudgeScoreReview } from '../backend/orchestrator.js';
import { judgeSchemaForStrategyIds, outputSchemas } from '../backend/agents/schemas.js';
import { OllamaClient } from '../backend/ollama.js';
import { validateAgentOutput } from '../backend/validation.js';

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
  { scenarios: ['optimistic', 'realistic', 'pessimistic'].map((type) => ({ type, outcome: `${type} outcome if the plan proceeds.`, assumptions: ['The timeline holds'], consequences: ['The user learns more'], earlyWarnings: ['Checkpoint slips'], strategyOutcomes: strategies.map(({ id }) => ({ strategyId: id, outcome: `${type} outcome for ${id}.`, assumptions: ['The timeline holds'], consequences: ['The user learns more'], earlyWarnings: ['Checkpoint slips'] })) })), strongestOption: 'option-a', fragilityFactors: ['Time pressure'], viableStrategyIds: ['option-a', 'option-b'], excludedStrategies: [] },
  { executiveSummary: 'Use a measured, time-boxed transition.', recommendedStrategyId: 'option-a', recommendation: 'Test the change within a fixed six-month window.', confidence: { level: 'medium', score: 72, rationale: 'The goals are clear but financial details remain unknown.' }, reasons: ['A checkpoint limits drift.', 'The gradual route preserves flexibility.'], alternatives: [{ strategyId: 'option-b', whyNot: 'It commits before key details are known.' }], riskAnalysis: [], assumptions: ['Savings remain available.'], uncertainties: ['Employer response.'], actionPlan: [{ timeframe: 'This week', action: 'Define the first checkpoint and budget threshold.' }], analystScoreReview: { topScoringStrategyIds: ['option-a'], selectedStrategyId: 'option-a', selectedScore: 70, overrideReason: '', ranking: [{ strategyId: 'option-a', score: 70, rank: 1 }, { strategyId: 'option-b', score: 65, rank: 2 }] }, agentDisagreements: [] },
];

async function createStore(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-orchestrator-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return await new JsonStore(directory).init();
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
  const settings = async () => ({
    ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:3b', timeoutMs: 10_000, style: 'balanced',
  });
  const fetchMock = async (_url, options) => {
    const request = JSON.parse(options.body);
    requests.push(request);
    const isJudge = Array.isArray(request.format?.properties?.recommendedStrategyId?.enum);
    const content = isJudge
      ? judgeContents[Math.min(judgeIndex++, judgeContents.length - 1)]
      : JSON.stringify(outputs[stageIndex++]);
    return new Response(JSON.stringify({
      model: 'qwen2.5:3b',
      created_at: new Date().toISOString(),
      message: { role: 'assistant', content },
      done: true,
      done_reason: 'stop',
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

test('agents execute in sequence, pass earlier outputs, and persist the final recommendation', async (t) => {
  const store = await createStore(t);
  const prompts = [];
  const schemas = [];
  const ollama = { chatJSON: async (prompt, options) => { prompts.push(prompt); schemas.push(options.schema); if (prompts.length === 1) options.onRetry?.({ attempt: 1, reason: 'OLLAMA_EMPTY' }); return structuredClone(outputs[prompts.length - 1]); } };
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
  assert.deepEqual(saved.stages.devilsAdvocate.output.challenges.map((item) => item.challengeId), ['challenge-01', 'challenge-02']);
  assert.ok(saved.report.scenarioAnalysis.scenarios.every((scenario) => scenario.strategyOutcomes.length === 2));
  assert.equal(saved.report.riskAnalysis[0].severity, 'unspecified');
  assert.equal(validateAgentOutput('report', saved.report), true);
  assert.ok(['strategist', 'analyst', 'devilsAdvocate', 'revision', 'simulator', 'judge'].every((stage) =>
    Date.parse(saved.stages[stage].startedAt) <= Date.parse(saved.stages[stage].completedAt)));
  assert.match(saved.stages.judge.notes[0], /carried forward from Devil/);
  assert.equal(prompts.length, 6);
  assert.match(prompts[1], /initialStrategy/);
  assert.match(prompts[2], /analysis/);
  assert.match(prompts[3], /challenge/);
  assert.match(prompts[3], /EXACT-TAIL-CHALLENGE/);
  assert.match(prompts[3], /EXACT-STRATEGY-TAIL/);
  assert.match(prompts[4], /EXACT-STRATEGY-TAIL/);
  assert.match(prompts[4], /revisedStrategy/);
  assert.match(prompts[5], /judgeEvidence|simulationContext/);
  assert.match(prompts[5], /"rank": 1/);
  assert.match(prompts[5], /challenge-01/);
  assert.match(prompts[3], /inference request supplies the complete JSON schema separately/);
  assert.doesNotMatch(prompts[3], /"enum":\["accepted","rejected"\]/);
  assert.deepEqual(schemas.slice(0, 5), ['strategist', 'analyst', 'devilsAdvocate', 'revision', 'simulator'].map((stage) => outputSchemas[stage]));
  assert.deepEqual(schemas[3], outputSchemas.revision);
  assert.deepEqual(schemas[3].properties.challengeResolutions.items.properties.disposition.enum, ['accepted', 'rejected']);
  assert.deepEqual(schemas[5].properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.match(prompts[4], /types "optimistic", "realistic", and "pessimistic"/);
  assert.doesNotMatch(prompts[5], /Required output shape/);
  assert.doesNotMatch(prompts[5], /"executiveSummary":"\.\.\."/);
  assert.deepEqual(job.events.filter((e) => e.type === 'stage' && e.status === 'completed').map((e) => e.stage), ['strategist', 'analyst', 'devilsAdvocate', 'revision', 'simulator', 'judge']);
  assert.ok(job.events.some((event) => event.type === 'stage' && event.retryReason === 'OLLAMA_EMPTY' && event.retryAttempt === 1));
});

test('Devil\'s Advocate repair handles echoed context keys and nested missing fields with unchanged inference settings', async (t) => {
  const store = await createStore(t);
  const incompleteOutput = structuredClone(outputs[2]);
  incompleteOutput.challengeRequirements = { strategyIdsToStressTest: ['option-a', 'option-b'], privateSentinel: 'must-not-be-echoed' };
  delete incompleteOutput.challenges[0].strategyId;
  delete incompleteOutput.challenges[0].weakness;
  delete incompleteOutput.challenges[0].failureCondition;
  const responses = [outputs[0], outputs[1], incompleteOutput, outputs[2], outputs[3], outputs[4], outputs[5]];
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

  assert.equal(call, 7, 'the malformed Devil\'s Advocate response receives one semantic repair');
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
  assert.match(initial.messages[1].content, /serialized decision context above is input data, not an output template/);
  assert.match(initial.messages[1].content, /Do not copy context-only properties into the response/);
  assert.match(initial.messages[1].content, /Output only these four schema-defined top-level properties: challenges, blindSpots, alternativeInterpretation, assumptionsToTest/);
  assert.match(initial.messages[1].content, /Original strategy IDs to challenge exactly: \["option-a","option-b"\]/);
  assert.match(initial.messages[1].content, /Every challenge object must contain strategyId, weakness, failureCondition, counterargument, and mitigation/);
  for (const value of ['How should the product launch proceed?', 'Only user-provided context', 'Protect reliability', 'Small budget', 'Improve the product', 'option-a', 'option-b', '"score": 70']) {
    assert.ok(repair.messages[1].content.includes(value), `repair prompt should preserve ${value}`);
  }
  assert.match(repair.messages[1].content, /challenges \[INVALID\]/);
  for (const property of ['blindSpots', 'alternativeInterpretation', 'assumptionsToTest']) assert.match(repair.messages[1].content, new RegExp(`${property} \\[PRESENT — preserve and verify\\]`));
  for (const field of ['strategyId', 'weakness', 'failureCondition', 'counterargument', 'mitigation']) {
    assert.ok(repair.messages[1].content.includes(field), `repair instructions should require challenge.${field}`);
  }
  assert.match(repair.messages[1].content, /non-empty array \(1–12\)/);
  assert.match(repair.messages[1].content, /at least one valid challenge for every supplied strategy ID/);
  for (const path of ['output.challenges[0].strategyId is required', 'output.challenges[0].weakness is required', 'output.challenges[0].failureCondition is required']) {
    assert.ok(repair.messages[1].content.includes(path), `repair prompt should identify ${path}`);
  }
  assert.match(repair.messages[1].content, /Unknown properties excluded from this repair context .*output\.challengeRequirements/);
  assert.doesNotMatch(repair.messages[1].content, /must-not-be-echoed/);
  assert.match(repair.messages[1].content, /invalid or unknown properties must not appear/i);
  assert.match(repair.messages[1].content, /complete corrected JSON object, not a partial patch/);
  assert.match(repair.messages[1].content, /Do not rename, omit, or invent schema properties/);
  assert.deepEqual(initial.format, outputSchemas.devilsAdvocate);
  assert.deepEqual(repair.format, initial.format);
  assert.deepEqual(repair.options, initial.options);
  assert.equal(initial.options.num_predict, 2100);
  assert.equal(repair.model, initial.model);
  assert.equal(repair.stream, initial.stream);
});

test('Devil\'s Advocate rejects invalid repaired challenges without persisting malformed output', async (t) => {
  const store = await createStore(t);
  const incompleteOutput = structuredClone(outputs[2]);
  incompleteOutput.challengeRequirements = { strategyIdsToStressTest: ['option-a', 'option-b'] };
  delete incompleteOutput.challenges[0].strategyId;
  delete incompleteOutput.challenges[0].weakness;
  delete incompleteOutput.challenges[0].failureCondition;
  const invalidRepair = structuredClone(incompleteOutput);
  const responses = [outputs[0], outputs[1], incompleteOutput, invalidRepair];
  let call = 0;
  const ollama = { chatJSON: async () => structuredClone(responses[call++]) };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Reject invalid challenge repair', question: 'Which option fits?' });
  await waitFor(orchestrator.jobs.get(record.id));
  const saved = await store.getDecision(record.id);

  assert.equal(call, 4);
  assert.equal(saved.status, 'failed');
  assert.equal(saved.stages.devilsAdvocate.status, 'failed');
  assert.equal(saved.stages.devilsAdvocate.output, null);
  assert.match(saved.error, /Devil's Advocate could not produce a valid structured response/);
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
  const strategist = { strategies: threeStrategies, objectives: [], knownFacts: [], assumptions: [], recommendedStrategyId: 'option-a', confidence: 0.7 };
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
  assert.match(analystPrompt, /"evaluateExactlyTheseStrategyIdsOnce":\s*\[\s*"option-a",\s*"option-b",\s*"option-c"\s*\]/);
  const revisionPrompt = prompt('revision', { strategist, analyst, devilsAdvocate: { challenges } });
  assert.match(revisionPrompt, /"preserveExactlyTheseStrategyIds":\s*\[\s*"option-a",\s*"option-b",\s*"option-c"\s*\]/);
  assert.match(revisionPrompt, /"resolveEveryChallengeId":\s*\[\s*"challenge-01",\s*"challenge-02",\s*"challenge-03"\s*\]/);
  const simulatorPrompt = prompt('simulator', { strategist, analyst, devilsAdvocate: { challenges }, revision });
  assert.match(simulatorPrompt, /"revisedStrategyIds":\s*\[\s*"option-a",\s*"option-b",\s*"option-c"\s*\]/);
  assert.match(simulatorPrompt, /types "optimistic", "realistic", and "pessimistic"/);
  const judgePrompt = prompt('judge', {
    strategist, analyst, devilsAdvocate: { challenges }, revision,
    simulator: { scenarios: [], strongestOption: 'option-c', viableStrategyIds: ['option-a', 'option-b', 'option-c'], excludedStrategies: [], fragilityFactors: [] },
  });
  assert.match(judgePrompt, /Follow judgeRequirements; ground the recommendation/);
  assert.match(judgePrompt, /"allowedRecommendedStrategyIds":\s*\[\s*"option-a",\s*"option-b",\s*"option-c"\s*\]/);
  assert.match(judgePrompt, /"name": "Use a staged hybrid"/);
  assert.match(judgePrompt, /"score": 91/);
  assert.match(judgePrompt, /"rank": 1/);
  assert.doesNotMatch(judgePrompt, /"initialStrategy"|"requiredDisagreementRows"|JSON schema \(follow required keys/);
  assert.ok(judgePrompt.length < 16_000, `Judge prompt should remain compact; received ${judgePrompt.length} characters`);
  assert.match(judgePrompt, /"priorAgentPositions":\s*{\s*"strategist": "option-a"/s);
  assert.doesNotMatch(judgePrompt, /Required output shape/);
  const strategistPrompt = prompt('strategist', {}, { decision: 'Choose a path', userSuggestedAlternatives: ['Local models', 'Paid cloud APIs', 'Hybrid architecture'] });
  assert.match(strategistPrompt, /"preserveEveryUserAlternativeExactlyOnce":\s*\[\s*"Local models",\s*"Paid cloud APIs",\s*"Hybrid architecture"\s*\]/);
});

test('Judge score review is derived from the exact Analyst output before cross-stage validation', async (t) => {
  const store = await createStore(t);
  let index = 0;
  const stageOutputs = structuredClone(outputs);
  stageOutputs[5].analystScoreReview = {
    topScoringStrategyIds: ['option-b'], selectedStrategyId: 'option-b', selectedScore: 0,
    overrideReason: '', ranking: [{ strategyId: 'option-b', score: 0, rank: 1 }],
  };
  const orchestrator = new DecisionOrchestrator({ store, ollama: { chatJSON: async () => structuredClone(stageOutputs[index++]) } });
  const record = await orchestrator.start({ title: 'Normalize score review', question: 'Which option fits?' });
  const job = orchestrator.jobs.get(record.id);
  await waitFor(job);
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'completed', saved.error);
  assert.deepEqual(saved.stages.judge.output.analystScoreReview, {
    topScoringStrategyIds: ['option-a'], selectedStrategyId: 'option-a', selectedScore: 70,
    overrideReason: '', ranking: [{ strategyId: 'option-a', score: 70, rank: 1 }, { strategyId: 'option-b', score: 65, rank: 2 }],
  });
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
  let outputIndex = 0;
  let judgeCalls = 0;
  const ollama = { chatJSON: async (prompt, options) => {
    prompts.push(prompt);
    schemas.push(options.schema);
    if (outputIndex < 5) return structuredClone(outputs[outputIndex++]);
    if (outputIndex === 5) {
      outputIndex += 1;
      judgeCalls += 1;
      return { ...structuredClone(outputs[5]), recommendedStrategyId: 'unknown-option' };
    }
    judgeCalls += 1;
    return structuredClone(outputs[5]);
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
  assert.deepEqual(schemas[5].properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.deepEqual(schemas[6].properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.match(prompts.at(-1), /Allowed Judge recommendation IDs and names with authoritative Analyst scores/);
  assert.match(prompts.at(-1), /"id":"option-a","name":"Take the gradual path","analystScore":70/);
  assert.match(prompts.at(-1), /"id":"option-b","name":"Make the full change","analystScore":65/);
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
    const ollama = { chatJSON: async () => {
      if (call < 5) return structuredClone(outputs[call++]);
      call += 1;
      return scenario.make();
    } };
    const orchestrator = new DecisionOrchestrator({ store, ollama });
    const record = await orchestrator.start({ title: `Invalid Judge ID: ${scenario.name}`, question: 'Which option fits?' });
    const job = orchestrator.jobs.get(record.id);
    await waitFor(job);
    const saved = await store.getDecision(record.id);
    assert.equal(call, 7, `${scenario.name}: initial Judge response plus semantic repair`);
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
  const ollama = { chatJSON: async () => {
    if (call < 5) return structuredClone(outputs[call++]);
    call += 1;
    return { ...structuredClone(outputs[5]), recommendedStrategyId: call === 6 ? 'unknown-first' : 'unknown-repair' };
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Unrepaired Judge ID', question: 'Which option fits?' });
  const job = orchestrator.jobs.get(record.id);
  await waitFor(job);
  const saved = await store.getDecision(record.id);
  assert.equal(call, 7);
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
  let outputIndex = 0;
  const ollama = { chatJSON: async (_prompt, options) => {
    if (options.schema === outputSchemas.judge || options.schema?.properties?.recommendedStrategyId?.enum) schemas.push(options.schema);
    const runIndex = Math.floor(outputIndex / outputs.length);
    const stageIndex = outputIndex % outputs.length;
    outputIndex += 1;
    return structuredClone((runIndex === 0 ? outputs : customOutputs)[stageIndex]);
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
  const requests = [];
  const judgeOutput = structuredClone(outputs[5]);
  judgeOutput.executiveSummary = 'Private note person@example.com token sk-test-secret must not enter diagnostics.';
  const ollama = createMockOllamaProvider([JSON.stringify(judgeOutput)], requests);
  const orchestrator = new DecisionOrchestrator({ store, ollama });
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

  assert.equal(result.decision.status, 'completed', result.decision.error);
  assert.equal(result.decision.report.recommendedStrategyId, 'option-a');
  assert.equal(result.publicEvents.some((event) => event.type === 'diagnostic'), false);
  assert.equal(telemetry.length, 6);
  assert.deepEqual(telemetry.map((event) => event.stage), ['strategist', 'analyst', 'devilsAdvocate', 'revision', 'simulator', 'judge']);
  assert.ok(telemetry.every((event) => event.decisionId === result.decision.id && event.attemptNumber === 1));
  assert.ok(telemetry.every((event) => event.prompt_eval_count === null && event.eval_count === null && event.tokensPerSecond === null));
  assert.doesNotMatch(JSON.stringify(telemetry), /Private note|person@example\.com|sk-test-secret|Sensitive founder/);
  assert.equal(requests.length, outputs.length);
  const judgeRequest = requests.at(-1);
  assert.deepEqual(judgeRequest.format.properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.deepEqual(judgeRequest.format.required.includes('recommendedStrategyId'), true);
  assert.deepEqual(judgeRequest.stream, false);
  assert.deepEqual(judgeRequest.messages[0].role, 'system');
  assert.equal(events.length, 1);
  assert.equal(events[0].attemptNumber, 1);
  assert.equal(events[0].validJson, true);
  assert.equal(events[0].requiredJudgeFieldsPresent, true);
  assert.match(events[0].rawResponseExcerpt, /REDACTED string/);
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
  assert.equal(requests.length, outputs.length + 1);
  assert.deepEqual(requests.at(-2).format, requests.at(-1).format, 'initial and repair requests must use the same dynamic schema');
  assert.deepEqual(requests.at(-2).format.properties.recommendedStrategyId.enum, ['option-a', 'option-b']);
  assert.match(requests.at(-1).messages[1].content, /Set recommendedStrategyId to exactly one listed ID/);
  assert.equal(diagnostics.length, 2);
  assert.deepEqual(diagnostics.map((item) => item.attemptNumber), [1, 2]);
  assert.deepEqual(diagnostics.map((item) => item.phase), ['initial', 'semantic-repair']);
  assert.ok(diagnostics.every((item) => item.validJson === true && item.requiredJudgeFieldsPresent === false));
  assert.ok(diagnostics.every((item) => item.stage === 'judge' && item.doneReason === 'stop'));
  assert.deepEqual(telemetry.slice(-2).map((item) => item.attemptNumber), [1, 2]);
  assert.deepEqual(telemetry.slice(-2).map((item) => item.providerAttemptNumber), [1, 1]);
  assert.deepEqual(telemetry.slice(-2).map((item) => item.phase), ['initial', 'semantic-repair']);
  assert.doesNotMatch(JSON.stringify(diagnostics), /Sensitive founder|person@example\.com/);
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
  assert.equal(requests.length, outputs.length + 1);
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
  assert.equal(requests.length, outputs.length + 1, 'five prior stage requests plus two Judge provider attempts');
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
  let calls = 0;
  const ollama = { chatJSON: async (_prompt, { signal }) => {
    calls += 1;
    if (calls === 1) return structuredClone(outputs[0]);
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  } };
  const orchestrator = new DecisionOrchestrator({ store, ollama });
  const record = await orchestrator.start({ title: 'Cancel run', question: 'Should we continue?' });
  const job = orchestrator.jobs.get(record.id);
  while (calls < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  await orchestrator.cancel(record.id);
  await waitFor(job);
  const saved = await store.getDecision(record.id);
  assert.equal(saved.status, 'cancelled');
  assert.equal(saved.stages.strategist.status, 'completed');
  assert.equal(saved.stages.analyst.status, 'cancelled');
});
