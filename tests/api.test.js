import { testStore } from './support/store.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { get, request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer, loadConfigFromFile } from 'vite';
import { createApp } from '../backend/server.js';
import { InferenceTelemetryStore } from '../backend/inference-telemetry.js';

async function withApi(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-api-'));
  const telemetry = await new InferenceTelemetryStore(directory).init();
  t.after(async () => {
    await telemetry.flush();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const store = await testStore(directory).init();
  await store.updateSettings({ internalSecret: 'must-not-leak' });
  const retries = [];
  const orchestrator = {
    jobs: new Map(),
    start: async (input) => {
      const now = new Date().toISOString();
      const record = { id: 'test-decision', title: input.title, question: input.question, createdAt: now, updatedAt: now, status: 'failed', stages: {}, report: null };
      await store.addDecision(record);
      return record;
    },
    retryFailedStage: async (id) => {
      retries.push(id);
      return { id, title: 'Hiring plan', status: 'running', currentStage: 'devilsAdvocate' };
    },
    attach: () => false,
    cancel: async () => false,
  };
  const ollama = {
    status: async () => ({ connected: true, model: 'qwen3:4b', modelAvailable: true, models: [{ name: 'qwen3:4b', size: 100 }] }),
    testConnection: async () => ({ ok: true, connected: true, model: 'qwen3:4b', modelAvailable: true }),
  };
  const server = createApp({ store, ollama, orchestrator, telemetry }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  return { base, store, telemetry, retries };
}

function retryStatus(origin, headers) {
  return new Promise((resolve, reject) => {
    const retry = request(`${origin}/api/decisions/test-decision/retry`, { method: 'POST', headers }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    retry.on('error', reject);
    retry.end();
  });
}

test('same-origin Retry works directly against the production API and rejects forwarded-origin claims', async (t) => {
  const { base, retries } = await withApi(t);
  const origin = new URL(base).origin;
  assert.equal(await retryStatus(origin, { Origin: origin, 'Sec-Fetch-Site': 'same-origin' }), 202);
  assert.equal(await retryStatus(origin, {
    Origin: 'http://unrelated.example',
    'X-Forwarded-Host': 'unrelated.example',
    'X-Forwarded-Proto': 'http',
    Forwarded: 'host=unrelated.example;proto=http',
  }), 403);
  assert.deepEqual(retries, ['test-decision']);
});

test('the real Vite development proxy preserves the same-origin Retry boundary', async (t) => {
  const { base, retries } = await withApi(t);
  const target = new URL(base).origin;
  const configPath = fileURLToPath(new URL('../vite.config.js', import.meta.url));
  const { config } = await loadConfigFromFile({ command: 'serve', mode: 'development' }, configPath, undefined, 'silent', undefined, 'runner');
  const apiProxy = config.server.proxy['/api'];
  const vite = await createViteServer({
    ...config, configFile: false, logLevel: 'silent',
    server: {
      ...config.server, port: 0, hmr: false, watch: null,
      proxy: { ...config.server.proxy, '/api': typeof apiProxy === 'string' ? target : { ...apiProxy, target } },
    },
  });
  t.after(() => vite.close());
  await vite.listen();
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
  assert.notEqual(origin, target);

  assert.equal(await retryStatus(origin, { Origin: origin, 'Sec-Fetch-Site': 'same-origin' }), 202);
  assert.equal(await retryStatus(origin, { Origin: target }), 403);
  assert.equal(await retryStatus(origin, {
    Origin: 'http://unrelated.example',
    'X-Forwarded-Host': 'unrelated.example',
    'X-Forwarded-Proto': 'http',
  }), 403);
  assert.equal(await retryStatus(origin, {
    Host: 'unrelated.example', Origin: 'http://unrelated.example',
  }), 403);
  assert.equal(await retryStatus(origin, { Origin: origin, 'Sec-Fetch-Site': 'cross-site' }), 403);
  assert.deepEqual(retries, ['test-decision']);
});

test('the loopback API rejects unexpected hosts, cross-origin requests, and malformed bodies', async (t) => {
  const { base } = await withApi(t);
  const request = (headers) => new Promise((resolve, reject) => {
    get(`${base}/health`, { headers }, (response) => { response.resume(); resolve(response); }).on('error', reject);
  });
  assert.equal((await request({ Host: 'unrelated.example' })).statusCode, 403);
  assert.equal((await request({ Origin: 'https://unrelated.example' })).statusCode, 403);
  assert.equal((await request({ Origin: 'null' })).statusCode, 403);
  assert.equal((await request({ 'Sec-Fetch-Site': 'cross-site' })).statusCode, 403);
  const local = await request({ Origin: new URL(base).origin });
  assert.equal(local.statusCode, 200);
  assert.equal(local.headers['cross-origin-resource-policy'], 'same-origin');
  const post = (body, headers = {}) => fetch(`${base}/decisions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body,
  });
  assert.equal((await post('{')).status, 400);
  assert.equal((await post(JSON.stringify({ data: 'a'.repeat(33_000) }))).status, 413);
  assert.equal((await post('{}', { 'Content-Encoding': 'gzip' })).status, 415);
});

test('API validates requests, exposes safe settings, and supports decision lifecycle endpoints', async (t) => {
  const { base } = await withApi(t);
  const health = await fetch(`${base}/health`).then((r) => r.json());
  assert.deepEqual(health, { ok: true, service: 'forkcast-api' });

  const settingsResponse = await fetch(`${base}/settings`);
  const settings = await settingsResponse.json();
  assert.equal(settingsResponse.status, 200);
  assert.equal(settings.model, 'qwen3:4b');
  assert.equal(settings.ollamaBaseUrl, 'http://127.0.0.1:11434');
  assert.equal(settings.timeoutMs, 300_000);
  assert.equal(JSON.stringify(settings).includes('must-not-leak'), false);

  const invalidTimeout = await fetch(`${base}/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ timeoutMs: 9_999 }) });
  assert.equal(invalidTimeout.status, 400);
  const updatedTimeout = await fetch(`${base}/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ timeoutMs: 240_000 }) });
  assert.equal(updatedTimeout.status, 200);
  assert.equal((await updatedTimeout.json()).timeoutMs, 240_000);

  const invalid = await fetch(`${base}/decisions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: '', question: 'A decision' }) });
  assert.equal(invalid.status, 400);

  const created = await fetch(`${base}/decisions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Hiring plan', question: 'Who should we hire?' }) });
  assert.equal(created.status, 202);
  assert.equal((await created.json()).id, 'test-decision');

  const stageRetry = await fetch(`${base}/decisions/test-decision/retry`, { method: 'POST' });
  assert.equal(stageRetry.status, 202);
  assert.deepEqual(await stageRetry.json(), { id: 'test-decision', status: 'running', title: 'Hiring plan', currentStage: 'devilsAdvocate' });

  const history = await fetch(`${base}/decisions?q=hiring`).then((r) => r.json());
  assert.equal(history.decisions.length, 1);
  assert.equal(history.decisions[0].title, 'Hiring plan');

  const deleted = await fetch(`${base}/decisions/test-decision`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.equal((await fetch(`${base}/decisions/test-decision`)).status, 404);

  assert.equal((await fetch(`${base}/ollama/status`).then((r) => r.json())).connected, true);
  assert.equal((await fetch(`${base}/ollama/test`, { method: 'POST' }).then((r) => r.json())).ok, true);
});

test('performance endpoint returns only retained run summaries for existing decisions', async (t) => {
  const { base, store, telemetry } = await withApi(t);
  const time = new Date().toISOString();
  await store.addDecision({
    id: 'historical', title: 'Saved private title', question: 'Which plan fits?', status: 'completed', createdAt: time, updatedAt: time,
  });
  const url = `${base}/decisions/historical/performance`;
  const before = await fetch(url);
  assert.equal(before.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await before.json(), { runs: [] });
  const run = telemetry.begin({ decisionId: 'historical', runId: 'fixture-rerun', runNumber: 2 });
  run.finishRun('completed');
  const summary = await fetch(url).then((r) => r.json());
  assert.equal(summary.runs[0].runId, 'fixture-rerun');
  assert.equal(summary.runs[0].status, 'completed');
  assert.doesNotMatch(JSON.stringify(summary), /Saved private title|Which plan fits|inference-telemetry\.json/);
  assert.equal((await fetch(`${base}/decisions/missing/performance`)).status, 404);
});
