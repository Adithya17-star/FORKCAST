import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { defaultStoreSettings, loadRuntimeConfig, projectRoot } from '../backend/config.js';
import { JsonStore } from '../backend/store.js';
import { testStore } from './support/store.js';

test('clean runtime configuration keeps production defaults', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-config-clean-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const config = loadRuntimeConfig({ env: {}, envFile: path.join(directory, '.env') });
  assert.deepEqual(config, {
    settings: defaultStoreSettings, timeoutOverrideMs: null, directory: path.join(projectRoot, 'data'),
    port: 3001, researchBaseUrl: 'http://127.0.0.1:8080',
  });
  assert.deepEqual(await testStore(directory).getSettings(), defaultStoreSettings);
});

test('invalid configured Ollama endpoints fail without returning their sensitive URL', () => {
  const envFile = path.join(projectRoot, 'nonexistent-config-fixture.env');
  for (const value of ['http://name:fixture-secret@localhost:11434', 'file:///example', 'https://ollama.example/?token=fixture-secret']) {
    assert.throws(() => loadRuntimeConfig({ env: { OLLAMA_BASE_URL: value }, envFile }), ({ message }) =>
      message.includes('OLLAMA_BASE_URL') && !message.includes('fixture-secret'));
  }
});

test('production shell wins over dotenv and persisted settings keep their precedence except explicit timeout', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'forkcast-config-override-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const envFile = path.join(directory, '.env');
  await fs.writeFile(envFile, [
    'OLLAMA_TIMEOUT_MS=350000', 'OLLAMA_MODEL=file-model', 'OLLAMA_BASE_URL=http://127.0.0.1:11441',
    'DATA_DIR=dotenv-data', 'PORT=3301', 'SEARXNG_BASE_URL=http://127.0.0.1:8380',
  ].join('\n'));
  const env = { OLLAMA_TIMEOUT_MS: '450000', OLLAMA_MODEL: 'shell-model', DATA_DIR: directory, PORT: '4301' };
  const config = loadRuntimeConfig({ env, envFile });
  assert.deepEqual(config.settings, {
    ...defaultStoreSettings, timeoutMs: 450_000, model: 'shell-model', ollamaBaseUrl: 'http://127.0.0.1:11441',
  });
  assert.equal(config.directory, directory);
  assert.equal(config.port, 4301);
  assert.equal(config.researchBaseUrl, 'http://127.0.0.1:8380');
  assert.equal(env.OLLAMA_BASE_URL, undefined);
  assert.deepEqual(await testStore(directory).getSettings(), defaultStoreSettings);
  const initial = await testStore(directory).init();
  await initial.updateSettings({ model: 'saved-model', ollamaBaseUrl: 'http://127.0.0.1:11455', timeoutMs: 200_000 });
  const production = await new JsonStore(undefined, config).init();
  assert.deepEqual(await production.getSettings(), {
    ...defaultStoreSettings, model: 'saved-model', ollamaBaseUrl: 'http://127.0.0.1:11455', timeoutMs: 450_000,
  });
});
