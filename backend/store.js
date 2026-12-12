import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadRuntimeConfig } from './config.js';
import { decisionIntegrityIssues, validateAgentOutput, validateDecisionInput, validateSettings } from './validation.js';

const transientRenameErrors = new Set(['EPERM', 'EACCES', 'EBUSY']);
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function atomicRename(source, destination, { rename = fs.rename, delay = wait } = {}) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try { return await rename(source, destination); }
    catch (error) {
      if (!transientRenameErrors.has(error.code) || attempt === 4) throw error;
      await delay(25 * (2 ** attempt));
    }
  }
}

const cleanString = (v, max = 100_000) => typeof v === 'string' && v.length <= max;
const isObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value));

function validDecision(record) {
  if (!isObject(record) || !cleanString(record.id, 100) || !cleanString(record.createdAt, 50) || Number.isNaN(Date.parse(record.createdAt)) ||
      !cleanString(record.updatedAt, 50) || Number.isNaN(Date.parse(record.updatedAt)) ||
      !['running', 'completed', 'failed', 'cancelled', 'interrupted'].includes(record.status)) return false;
  if (!validateDecisionInput({
    title: record.title, question: record.question, context: record.context ?? '', objectives: record.objectives ?? '',
    constraints: record.constraints ?? [], alternatives: record.alternatives ?? [], measures: record.measures,
  }).ok) return false;
  if (record.stages !== undefined) {
    if (!isObject(record.stages) || Object.keys(record.stages).length > 6) return false;
    for (const [key, stage] of Object.entries(record.stages)) {
      if (!['strategist', 'analyst', 'devilsAdvocate', 'revision', 'simulator', 'judge'].includes(key) || !isObject(stage) ||
          !['waiting', 'thinking', 'completed', 'failed', 'cancelled'].includes(stage.status)) return false;
      // Earlier versions could persist structurally valid model text that used
      // placeholders. Keep those historical decisions readable while new live
      // outputs remain subject to strict placeholder validation in the workflow.
      if (stage.status === 'completed' && !validateAgentOutput(key, stage.output, {
        allowPlaceholders: !(record.integrityVersion >= 4), allowLegacyConfidencePercent: !(record.integrityVersion >= 3),
        allowKnownPersistedTitleCutoff: key === 'strategist',
      })) return false;
      if (stage.error !== undefined && !cleanString(stage.error, 2000)) return false;
      if (stage.notes !== undefined && (!Array.isArray(stage.notes) || stage.notes.length > 5 || !stage.notes.every((note) => cleanString(note, 1000)))) return false;
    }
  }
  if (record.report !== undefined && record.report !== null && !validateAgentOutput('report', record.report, {
    allowPlaceholders: !(record.integrityVersion >= 4), allowLegacyConfidencePercent: !(record.integrityVersion >= 3),
  })) return false;
  // Older version-2 records may predate complete Devil's Advocate coverage checks.
  // Keep them readable while new live workflow outputs remain strictly validated.
  if (record.integrityVersion !== undefined && decisionIntegrityIssues(record, {
    allowLegacyChallengeCoverage: true,
    allowLegacyObjectiveMismatch: true,
    allowHistoricalScenarioLanguage: true,
    allowHistoricalStrategyRows: true,
  }).length) return false;
  return true;
}

export function isValidStore(value) {
  return Boolean(value && typeof value === 'object' && value.version === 1 && Array.isArray(value.decisions) &&
    value.decisions.length <= 10_000 && value.decisions.every(validDecision) && isObject(value.settings) &&
    typeof value.settings.ollamaBaseUrl === 'string' && typeof value.settings.model === 'string' &&
    typeof value.settings.timeoutMs === 'number' && Number.isFinite(value.settings.timeoutMs) && value.settings.timeoutMs >= 10_000 && value.settings.timeoutMs <= 600_000 &&
    validateSettings(value.settings).ok);
}

export class JsonStore {
  constructor(directory, config = loadRuntimeConfig()) {
    this.directory = directory ?? config.directory;
    this.filePath = path.join(this.directory, 'forkcast.json');
    this.defaultSettings = { ...config.settings };
    this.timeoutOverrideMs = config.timeoutOverrideMs ?? null;
    this.data = { version: 1, settings: { ...this.defaultSettings }, decisions: [] };
    this.writeQueue = Promise.resolve();
  }

  async init() {
    await fs.mkdir(this.directory, { recursive: true });
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!isValidStore(parsed)) throw new Error('Stored data failed validation.');
      this.data = parsed;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        const quarantinePath = `${this.filePath}.invalid-${Date.now()}`;
        await fs.rename(this.filePath, quarantinePath).catch(() => {});
        this.data = { version: 1, settings: { ...this.defaultSettings }, decisions: [] };
      }
    }
    let interrupted = false;
    for (const decision of this.data.decisions) {
      if (decision.status === 'running') {
        decision.status = 'interrupted';
        decision.error = 'The server restarted before this analysis finished.';
        decision.updatedAt = new Date().toISOString();
        interrupted = true;
      }
    }
    const timeoutOverrideMs = this.timeoutOverrideMs;
    const timeoutChanged = timeoutOverrideMs !== null && this.data.settings.timeoutMs !== timeoutOverrideMs;
    if (interrupted || !this.data.settings.ollamaBaseUrl || timeoutChanged) {
      this.data.settings = { ...this.defaultSettings, ...this.data.settings };
      if (timeoutOverrideMs !== null) this.data.settings.timeoutMs = timeoutOverrideMs;
      await this.persist();
    }
    return this;
  }

  async persist() {
    const write = async () => {
      const tempPath = `${this.filePath}.${randomUUID()}.tmp`;
      const content = JSON.stringify(this.data, null, 2);
      await fs.writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      try { await atomicRename(tempPath, this.filePath); }
      catch (error) { await fs.rm(tempPath, { force: true }); throw error; }
    };
    this.writeQueue = this.writeQueue.then(write, write);
    await this.writeQueue;
  }

  async getSettings() { return { ...this.data.settings }; }
  async updateSettings(settings) {
    const validation = validateSettings(settings);
    if (!validation.ok) throw new Error(validation.errors.join(' '));
    this.data.settings = { ...this.data.settings, ...settings };
    await this.persist();
    return this.getSettings();
  }
  async addDecision(record) {
    this.data.decisions.unshift(record);
    await this.persist();
    return record;
  }
  async updateDecision(id, patch) {
    const index = this.data.decisions.findIndex((record) => record.id === id);
    if (index < 0) return null;

    const current = this.data.decisions[index];
    const updated = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };

    // Current completions must have valid, placeholder-free
    // Judge and report outputs. Historical records remain readable.
    if (current.status !== 'completed' &&
        updated.status === 'completed' &&
        [3, 4, 5, 6, 7].includes(updated.integrityVersion)) {
      if (!validateAgentOutput('judge', updated.stages?.judge?.output) ||
          !validateAgentOutput('report', updated.report)) {
        throw new Error(
          'Newly completed decisions must contain valid, placeholder-free Judge and report outputs.',
        );
      }
      if (updated.integrityVersion >= 4 && !validDecision(updated)) throw new Error('Completed decision assessment failed integrity validation.');
    }

    this.data.decisions[index] = updated;
    try {
      await this.persist();
    } catch (error) {
      this.data.decisions[index] = current;
      throw error;
    }

    return updated;
  }
  async getDecision(id) { return this.data.decisions.find((record) => record.id === id) ?? null; }
  async listDecisions(query = '') {
    const normalized = query.trim().toLowerCase();
    return this.data.decisions.filter((record) => !normalized || `${record.title} ${record.question}`.toLowerCase().includes(normalized));
  }
  async deleteDecision(id) {
    const before = this.data.decisions.length;
    this.data.decisions = this.data.decisions.filter((record) => record.id !== id);
    if (before !== this.data.decisions.length) await this.persist();
    return before !== this.data.decisions.length;
  }
}
