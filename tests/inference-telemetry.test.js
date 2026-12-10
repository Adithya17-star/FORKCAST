import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { InferenceTelemetryStore } from '../backend/inference-telemetry.js';
import { OllamaClient } from '../backend/ollama.js';
import { defaultStoreSettings } from '../backend/config.js';

async function fixture(t, options) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-metrics-'));
  const telemetry = await new InferenceTelemetryStore(directory, options).init();
  t.after(async () => {
    await telemetry.flush();
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { directory, telemetry };
}

function open(telemetry, n = 1) {
  const trace = telemetry.begin({ decisionId: 'fixture-decision', runId: `run-${n}`, runNumber: n });
  trace.startStage('strategist');
  trace.startComponent('response');
  return trace;
}

const response = (value) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });

test('mock provider retry is counted independently of the logical component and preserves metric coverage', async (t) => {
  const { telemetry } = await fixture(t);
  const trace = open(telemetry);
  const responses = [
    response({ message: { content: '{"private":' }, done_reason: 'length', eval_count: 5 }),
    response({
      message: { content: '{"private":"raw-response-secret"}' }, done_reason: 'stop', prompt_eval_count: 120,
      eval_count: 40, prompt_eval_duration: 2e9, eval_duration: 4e9, load_duration: 5e8,
    }),
  ];
  const client = new OllamaClient(async () => defaultStoreSettings, async () => responses.shift());
  let request;
  await client.chatJSON('raw-prompt-secret', {
    onRequestStart: (event) => { request = trace.dispatch({ ...event, credentials: 'request-credential-secret' }); },
    onTelemetry: (event) => trace.receive(request, { ...event, research: 'external-research-secret' }),
  });
  trace.finishRun('completed');
  await telemetry.flush();

  const [run] = telemetry.forDecision('fixture-decision');
  assert.equal(run.logicalComponentCount, 1);
  assert.equal(run.providerRequestCount, 2);
  assert.equal(run.providerRetryCount, 1);
  assert.equal(run.semanticRepairCount, 0);
  assert.deepEqual(run.promptTokens, { total: 120, measuredRequests: 1 });
  assert.deepEqual(run.generatedTokens, { total: 45, measuredRequests: 2 });
  const [component] = run.stages[0].components;
  const [first, second] = component.requests;
  assert.deepEqual([first.status, first.failureCategory, first.stopReason], ['failed', 'OLLAMA_TRUNCATED', 'length']);
  assert.deepEqual([first.promptTokens, first.promptEvaluationMs, first.generationMs, first.modelLoadingMs], [null, null, null, null]);
  assert.deepEqual([second.status, second.model, second.stopReason], ['completed', 'qwen3:4b', 'stop']);
  assert.deepEqual([second.promptEvaluationMs, second.generationMs, second.modelLoadingMs], [2000, 4000, 500]);
  assert.ok(first.startedAt && first.endedAt && component.startedAt && component.endedAt && run.startedAt && run.endedAt);
  assert.equal(run.accumulatedRequestMs.total, first.durationMs + second.durationMs);
  assert.ok(run.durationMs >= run.stages[0].durationMs);
  assert.ok(run.stages[0].durationMs >= component.durationMs);
  assert.deepEqual(run.slowestComponents, [{ stage: 'strategist', component: 'response', durationMs: component.durationMs }]);
  assert.doesNotMatch(await fs.readFile(telemetry.file, 'utf8'), /raw-prompt|raw-response|credential-secret|external-research/);
});

test('startup marks open scopes interrupted and preserves known measurements without inventing a crash time', async (t) => {
  const { telemetry, directory } = await fixture(t);
  const trace = open(telemetry);
  trace.repair('full-response');
  trace.dispatch({ startedAt: new Date().toISOString(), phase: 'semantic-repair', attemptNumber: 1, model: 'qwen3:4b' });
  await telemetry.flush();
  const reopened = await new InferenceTelemetryStore(directory).init();
  const [run] = reopened.forDecision('fixture-decision');
  const [component] = run.stages[0].components;
  assert.ok(run.observedInterruptedAt);
  assert.deepEqual(run.failedLocation, { stage: 'strategist', component: 'response' });
  assert.equal(component.repairType, 'full-response');
  assert.equal(component.repairOutcome, 'interrupted');
  for (const row of [run, run.stages[0], component, component.requests[0]]) {
    assert.equal(row.status, 'interrupted');
    assert.equal(row.durationMs, null);
    assert.equal(row.endedAt, null);
  }
  assert.deepEqual(run.accumulatedRequestMs, { total: null, measuredRequests: 0 });
  assert.deepEqual(run.promptTokens, { total: null, measuredRequests: 0 });
  assert.deepEqual((await new InferenceTelemetryStore(directory).init()).forDecision('fixture-decision'), [run]);
});

test('retention serializes overlapping writers and keeps active runs', async (t) => {
  const { telemetry, directory } = await fixture(t, { maxRuns: 2 });
  const first = open(telemetry);
  open(telemetry, 2).finishRun('completed');
  const third = open(telemetry, 3);
  assert.equal(telemetry.begin({ decisionId: 'fixture-decision', runId: 'run-4', runNumber: 4 }), null);
  third.finishRun('failed', 'AGENT_VALIDATION');
  first.finishRun('completed');
  await telemetry.flush();
  const reopened = await new InferenceTelemetryStore(directory, { maxRuns: 2 }).init();
  assert.deepEqual(reopened.forDecision('fixture-decision').map(({ runNumber, status }) => [runNumber, status]), [[1, 'completed'], [3, 'failed']]);
  assert.deepEqual(await fs.readdir(directory), ['inference-telemetry.json']);
});

test('corrupt and unwritable telemetry never affects the decision file or successful trace', async (t) => {
  const { telemetry, directory } = await fixture(t);
  const decisionFile = path.join(directory, 'forkcast.json');
  const oldDecision = '{"original":"historical-file-marker"}';
  await fs.writeFile(decisionFile, oldDecision);
  await fs.writeFile(telemetry.file, '{invalid diagnostic payload');
  const recovered = await new InferenceTelemetryStore(directory).init();
  assert.deepEqual(recovered.forDecision('fixture-decision'), []);
  open(recovered).finishRun('completed');
  await recovered.flush();
  assert.equal((await new InferenceTelemetryStore(directory).init()).forDecision('fixture-decision')[0].status, 'completed');
  assert.equal(await fs.readFile(decisionFile, 'utf8'), oldDecision);

  const unwritable = await new InferenceTelemetryStore(decisionFile).init();
  open(unwritable).finishRun('completed');
  await unwritable.flush();
  assert.equal(unwritable.forDecision('fixture-decision')[0].status, 'completed');
  assert.equal(await fs.readFile(decisionFile, 'utf8'), oldDecision);
});
