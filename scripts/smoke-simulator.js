import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { projectRoot } from '../backend/config.js';
import { isValidStore } from '../backend/store.js';
import { decisionIntegrityIssues } from '../backend/validation.js';
import { evaluateDecision } from '../backend/decision-integrity.js';
import { ComponentCheckpointStore, checkpointFingerprint } from '../backend/component-checkpoints.js';
import { InferenceTelemetryStore } from '../backend/inference-telemetry.js';
import { DecisionOrchestrator, researchPromptContext, stageCheckpointScope } from '../backend/orchestrator.js';
import { unavailableResearch } from '../backend/research.js';
import { OllamaClient } from '../backend/ollama.js';

const benchmarkId = 'bc31e9b2-6370-414c-862d-5df3bffc9533';
const settings = { model: 'qwen3:4b', style: 'balanced', timeoutMs: 450_000, ollamaBaseUrl: 'http://127.0.0.1:11434' };
const upstream = ['strategist', 'analyst', 'devilsAdvocate', 'revision'];

// This entry point owns no writable decision store. Only the classification
// checkpoint is eligible for reuse, so each requested scenario always runs.
export async function smokeSimulator({ sourceDirectory, decisionId, ollama, signal, scenario = 'optimistic' }) {
  if (!['optimistic', 'realistic', 'pessimistic', 'all'].includes(scenario)) throw new Error('Expected optimistic, realistic, pessimistic or all.');
  const source = JSON.parse(await fs.readFile(path.join(sourceDirectory, 'forkcast.json'), 'utf8'));
  const record = source.decisions.find(({ id }) => id === decisionId);
  if (!record || record.integrityVersion !== 7 || record.status !== 'failed' || record.stages?.simulator?.status !== 'failed' ||
      record.stages.judge?.status !== 'waiting' || upstream.some((key) => record.stages[key]?.status !== 'completed') ||
      !isValidStore({ ...source, decisions: [record] }) || decisionIntegrityIssues(record).length) {
    throw new Error('Expected a validated V7 decision stopped at Simulator.');
  }
  const outputs = Object.fromEntries(upstream.map((key) => [key, record.stages[key].output]));
  const modelDigest = await ollama.modelDigest(settings, signal);
  if (!modelDigest?.startsWith('359d7dd4bcda')) throw new Error('Expected local qwen3:4b model ID 359d7dd4bcda.');
  const directory = await fs.mkdtemp(path.join(projectRoot, '.forkcast-smoke-'));
  const telemetry = new InferenceTelemetryStore(directory);
  const checkpoints = new ComponentCheckpointStore(directory);
  try {
    const slot = checkpointFingerprint([record.id, record.checkpointLineage, 'simulator', 'classification']);
    const saved = await new ComponentCheckpointStore(sourceDirectory).init();
    const entry = saved.entries.get(slot);
    if (entry) checkpoints.entries.set(slot, structuredClone(entry));
    const runner = new DecisionOrchestrator({ ollama, telemetry, checkpoints });
    const runId = randomUUID();
    const trace = telemetry.begin({ decisionId, runId, runNumber: 1 });
    const job = { id: decisionId, record, trace, clients: new Set(), events: [], reuseCheckpoints: true,
      researchPromptContext: researchPromptContext(unavailableResearch()) };
    runner.jobs.set(decisionId, job);
    trace.startStage('simulator');
    let result = 'failed';
    let unavailableRows = 0;
    let gaps = [];
    let checks = [];
    try {
      const context = { decision: record.question, constraints: record.constraints };
      const options = {
        stage: 'simulator', runId, runNumber: 1, signal, settingsSnapshot: settings, modelDigest,
        checkpointScope: stageCheckpointScope(record, 'simulator', settings, outputs), checkpointSlots: [],
      };
      let simulator;
      if (scenario === 'all') simulator = await runner.generateSimulator(job, context, outputs, settings, options);
      else {
        const { classification, scenarios } = await runner.generateScenarioComponents(job, context, outputs, settings, options, [scenario]);
        simulator = { ...classification, scenarios };
      }
      const assessment = evaluateDecision({ ...record, scenarioValidationVersion: 4 }, { ...outputs, simulator });
      gaps = assessment.scenarioGaps ?? [];
      checks = assessment.strategies.flatMap(({ strategyId, scenarios }) => scenarios.flatMap(({ type, checks }) =>
        checks.map(({ status, requirementId }) => ({ strategyId, type, requirementId, status }))));
      unavailableRows = simulator.scenarios.flatMap((item) => item.strategyOutcomes).filter((row) => !row.outcome).length;
      if (await ollama.modelDigest(settings, signal) !== modelDigest) throw new Error('Model identity changed.');
      trace.finishRun('completed');
      result = gaps.length || telemetry.forDecision(decisionId)[0].stages[0].components.some((item) =>
        item.repairOutcome === 'fallback-used') ? 'partial' : 'validated';
    } catch (error) {
      trace.finishRun(signal?.aborted ? 'cancelled' : 'failed', error.code);
    }
    const run = telemetry.forDecision(decisionId)[0];
    return {
      result, model: settings.model, modelId: modelDigest.slice(0, 12), scenario, unavailableRows, gaps,
      checks, durationMs: run.durationMs, providerRequests: run.providerRequestCount,
      promptTokens: run.promptTokens, generatedTokens: run.generatedTokens, failureCategory: run.failureCategory,
      components: run.stages[0].components.map((item) => ({
        component: item.component, status: item.status, checkpoint: item.checkpointStatus, durationMs: item.durationMs,
        route: item.repairType, outcome: item.repairOutcome, issues: item.validationIssues, fields: item.validationFields,
        recovery: item.strategyRecovery,
        requests: item.requests.map(({ phase, attempt, status, promptTokens, generatedTokens, stopReason, durationMs }) =>
          ({ phase, attempt, status, promptTokens, generatedTokens, stopReason, durationMs })),
      })),
    };
  } finally {
    await telemetry.flush();
    await fs.rm(telemetry.file, { force: true });
    await fs.rm(checkpoints.file, { force: true });
    await fs.rmdir(directory);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  const ollama = new OllamaClient(async () => settings);
  try {
    const summary = await smokeSimulator({
      scenario: process.argv[2], sourceDirectory: path.join(projectRoot, 'data'), decisionId: benchmarkId, ollama, signal: controller.signal,
    });
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.result === 'validated' ? 0 : summary.result === 'partial' ? 2 : 1;
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Unable to parse the local decision store.' : error.message);
    process.exitCode = 1;
  } finally {
    await ollama.dispatcher.close();
  }
}
