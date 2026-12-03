import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../backend/store.js';
import { createApp } from '../backend/server.js';

async function withApi(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-api-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = await new JsonStore(directory).init();
  await store.updateSettings({ internalSecret: 'must-not-leak' });
  const orchestrator = {
    jobs: new Map(),
    start: async (input) => {
      const now = new Date().toISOString();
      const record = { id: 'test-decision', title: input.title, question: input.question, createdAt: now, updatedAt: now, status: 'failed', stages: {}, report: null };
      await store.addDecision(record);
      return record;
    },
    retryFailedStage: async (id) => ({ id, title: 'Hiring plan', status: 'running', currentStage: 'devilsAdvocate' }),
    attach: () => false,
    cancel: async () => false,
  };
  const ollama = {
    status: async () => ({ connected: true, model: 'qwen2.5:3b', modelAvailable: true, models: [{ name: 'qwen2.5:3b', size: 100 }] }),
    testConnection: async () => ({ ok: true, connected: true, model: 'qwen2.5:3b', modelAvailable: true }),
  };
  const server = createApp({ store, ollama, orchestrator }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  return { base, store };
}

test('API validates requests, exposes safe settings, and supports decision lifecycle endpoints', async (t) => {
  const { base } = await withApi(t);
  const health = await fetch(`${base}/health`).then((r) => r.json());
  assert.deepEqual(health, { ok: true, service: 'forkcast-api' });

  const settingsResponse = await fetch(`${base}/settings`);
  const settings = await settingsResponse.json();
  assert.equal(settingsResponse.status, 200);
  assert.equal(settings.model, 'qwen2.5:3b');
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
