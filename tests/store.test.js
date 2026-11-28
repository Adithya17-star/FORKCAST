import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { atomicRename, isValidStore, JsonStore } from '../backend/store.js';

async function tempStore(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-store-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return { directory, store: await new JsonStore(directory).init() };
}

test('JSON persistence survives a new store instance and supports search/update/delete', async (t) => {
  const { directory, store } = await tempStore(t);
  await store.addDecision({ id: 'abc', title: 'Career move', question: 'Change jobs?', status: 'completed', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
  await store.updateSettings({ model: 'qwen2.5:3b' });
  const reopened = await new JsonStore(directory).init();
  assert.equal((await reopened.getDecision('abc')).title, 'Career move');
  assert.equal((await reopened.getSettings()).model, 'qwen2.5:3b');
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
  const recovered = await new JsonStore(directory).init();
  assert.equal((await recovered.getSettings()).model, 'qwen2.5:3b');
  const files = await fs.readdir(directory);
  assert.ok(files.some((name) => name.startsWith('forkcast.json.invalid-')));

  await recovered.addDecision({ id: 'active', title: 'Interrupted run', question: 'Question?', status: 'running', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  const afterRestart = await new JsonStore(directory).init();
  assert.equal((await afterRestart.getDecision('active')).status, 'interrupted');
});

test('legacy saved decisions without integrity metadata remain valid and readable', () => {
  const legacy = {
    version: 1,
    settings: { ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:3b', timeoutMs: 120000, style: 'balanced' },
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
    settings: { ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:3b', timeoutMs: 120_000, style: 'balanced' },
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

test('store loading preserves version-2 decisions saved before Devil\'s Advocate coverage was enforced', () => {
  const strategies = [
    { id: 'option-a', title: 'Option A', description: 'Take the first path.', rationale: 'It fits the stated goal.' },
    { id: 'option-b', title: 'Option B', description: 'Take the second path.', rationale: 'It moves faster.' },
  ];
  const historical = {
    version: 1,
    settings: { ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:3b', timeoutMs: 120_000, style: 'balanced' },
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

test('OLLAMA_TIMEOUT_MS overrides a persisted timeout without changing decision history', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-timeout-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const original = {
    version: 1,
    settings: { ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:3b', style: 'balanced', timeoutMs: 120_000 },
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
