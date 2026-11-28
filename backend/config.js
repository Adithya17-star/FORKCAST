import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const projectRoot = path.resolve(here, '..');

try {
  const envText = fs.readFileSync(path.join(projectRoot, '.env'), 'utf8');
  for (const line of envText.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    const value = match[2].replace(/^(["'])(.*)\1$/, '$2');
    process.env[match[1]] = value;
  }
} catch (error) { if (error.code !== 'ENOENT') throw error; }

const configuredTimeout = process.env.OLLAMA_TIMEOUT_MS === undefined ? Number.NaN : Number(process.env.OLLAMA_TIMEOUT_MS);
export const timeoutOverrideMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0
  ? Math.max(10_000, Math.min(600_000, Math.round(configuredTimeout)))
  : null;
const ollamaTimeout = timeoutOverrideMs ?? 300_000;

export const defaults = {
  ollamaBaseUrl: process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434',
  model: process.env.OLLAMA_MODEL || 'qwen2.5:3b',
  timeoutMs: ollamaTimeout,
  style: 'balanced',
};

export const serverPort = Number(process.env.PORT) || 3001;
