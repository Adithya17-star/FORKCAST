import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serviceBaseUrl } from './service-url.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const projectRoot = path.resolve(here, '..');

export const defaultStoreSettings = Object.freeze({
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  model: 'qwen3:4b',
  timeoutMs: 300_000,
  style: 'balanced',
});

export function loadRuntimeConfig({ env = process.env, envFile = path.join(projectRoot, '.env') } = {}) {
  const keyFor = (name) => process.platform === 'win32' ? name.toUpperCase() : name;
  const values = Object.assign(Object.create(null), Object.fromEntries(
    Object.entries(env).map(([key, value]) => [keyFor(key), value]),
  ));
  try {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!match || values[keyFor(match[1])] !== undefined) continue;
      values[keyFor(match[1])] = match[2].replace(/^(["'])(.*)\1$/, '$2');
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }

  const timeout = Number(values.OLLAMA_TIMEOUT_MS);
  const timeoutOverrideMs = Number.isFinite(timeout) && timeout > 0
    ? Math.max(10_000, Math.min(600_000, Math.round(timeout))) : null;
  const ollamaBaseUrl = serviceBaseUrl(values.OLLAMA_BASE_URL || defaultStoreSettings.ollamaBaseUrl);
  if (!ollamaBaseUrl) throw new Error('OLLAMA_BASE_URL must be an HTTP(S) base URL without credentials, query, or fragment.');
  return {
    settings: {
      ...defaultStoreSettings,
      ollamaBaseUrl,
      model: values.OLLAMA_MODEL || defaultStoreSettings.model,
      timeoutMs: timeoutOverrideMs ?? defaultStoreSettings.timeoutMs,
    },
    timeoutOverrideMs,
    directory: values.DATA_DIR ? path.resolve(values.DATA_DIR) : path.join(projectRoot, 'data'),
    port: Number(values.PORT) || 3001,
    researchBaseUrl: values.SEARXNG_BASE_URL || 'http://127.0.0.1:8080',
  };
}
