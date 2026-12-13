import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { atomicRename } from './store.js';

const stages = new Set(['strategist', 'analyst', 'devilsAdvocate', 'revision', 'simulator', 'judge']);
const statuses = new Set(['running', 'completed', 'failed', 'cancelled', 'interrupted']);
const failures = new Set([
  'CANCELLED', 'INTERRUPTED', 'OLLAMA_ERROR', 'OLLAMA_TIMEOUT', 'OLLAMA_HTTP', 'OLLAMA_UNAVAILABLE',
  'OLLAMA_BAD_RESPONSE', 'OLLAMA_EMPTY', 'OLLAMA_TRUNCATED', 'OLLAMA_UNEXPECTED', 'OLLAMA_MALFORMED_JSON',
  'AGENT_VALIDATION', 'REPORT_VALIDATION', 'UNEXPECTED_ERROR',
]);
const stops = new Set(['stop', 'length', 'tool_calls', 'load', 'unload']);
const repairTypes = new Set(['judge-fields', 'outcome-only', 'scenario-fields', 'strategy-rows', 'full-response']);
const repairOutcomes = new Set(['succeeded', 'failed', 'fallback-used', 'partial', 'cancelled', 'interrupted']);
const scenarioIssueCodes = new Set(['structure', 'outcome-detail', 'missing-detail', 'foreign-activity', 'shared-activity',
  'repeated-outcome', 'unchanged-driver', 'unsupported-ranking', 'measurement']);
const safeScenarioCodes = (codes) => [...new Set(Array.isArray(codes) ? codes.filter((code) => scenarioIssueCodes.has(code)) : [])];
const scenarioField = /^output\.(?:strategyOutcomes\[[0-5]\]\.)?(?:outcome|assumptions|consequences|earlyWarnings|risks|projections|cashFlows|sharedActivities|unchangedProjections)$/;
const safeFields = (paths) => [...new Set(paths.filter((path) => typeof path === 'string' && scenarioField.test(path)))].slice(0, 16);
const checkpointStatuses = new Set(['hit', 'miss', 'invalidated', 'unavailable']);
const positive = (value) => Number.isFinite(value) && value >= 0 ? value : null;
const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
const iso = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;
const id = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(value) ? value : null;
const modelTag = (value) => typeof value === 'string' && value.length <= 120 &&
  /^[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._-]*){0,2}(?::[a-zA-Z0-9][a-zA-Z0-9._-]*)?$/.test(value) ? value : null;
const oneOf = (values, value) => values.has(value) ? value : null;
const category = (code) => oneOf(failures, code) ?? 'UNEXPECTED_ERROR';
const nsToMs = (value) => positive(value) === null ? null : value / 1_000_000;
const maxComponents = 64;
const maxRequests = 4;
// One complete scenario plus at most six focused calls, each with one provider retry.
const maxStrategyRecoveryRequests = 14;
const requestLimit = (component) => component.repairType === 'strategy-rows' ? maxStrategyRecoveryRequests : maxRequests;
const maxFileBytes = 8 * 1024 * 1024;

const timingFields = (row) => ({
  startedAt: iso(row.startedAt), endedAt: iso(row.endedAt),
  durationMs: positive(row.durationMs), status: oneOf(statuses, row.status),
  failureCategory: oneOf(failures, row.failureCategory),
});
const requestFields = (row) => ({
  ...timingFields(row), phase: row.phase === 'semantic-repair' ? 'semantic-repair' : 'initial',
  attempt: count(row.attempt), model: modelTag(row.model),
  promptTokens: count(row.promptTokens), generatedTokens: count(row.generatedTokens),
  promptEvaluationMs: positive(row.promptEvaluationMs), generationMs: positive(row.generationMs),
  modelLoadingMs: positive(row.modelLoadingMs), stopReason: oneOf(stops, row.stopReason),
});

function cleanRun(row) {
  return {
    ...timingFields(row), decisionId: id(row.decisionId), runId: id(row.runId), runNumber: count(row.runNumber),
    observedInterruptedAt: iso(row.observedInterruptedAt), limited: row.limited === true,
    stages: row.stages.slice(0, stages.size).map((item) => ({
      ...timingFields(item), stage: oneOf(stages, item.stage),
      components: item.components.slice(0, maxComponents).map((component) => ({
        ...timingFields(component), component: id(component.component),
        repairType: oneOf(repairTypes, component.repairType), repairOutcome: oneOf(repairOutcomes, component.repairOutcome),
        ...(component.validationIssues ? { validationIssues: {
          initial: safeScenarioCodes(component.validationIssues.initial),
          'semantic-repair': safeScenarioCodes(component.validationIssues['semantic-repair']),
        } } : {}),
        ...(component.validationFields ? { validationFields: {
          initial: safeFields(component.validationFields.initial),
          'semantic-repair': safeFields(component.validationFields['semantic-repair']),
        } } : {}),
        ...(component.checkpointStatus ? { checkpointStatus: oneOf(checkpointStatuses, component.checkpointStatus) } : {}),
        ...(component.repairType === 'strategy-rows' && component.strategyRecovery ? {
          strategyRecovery: {
            affectedStrategies: Math.min(6, count(component.strategyRecovery.affectedStrategies) ?? 0),
            checkpoints: Object.fromEntries([...checkpointStatuses].map((status) =>
              [status, Math.min(6, count(component.strategyRecovery.checkpoints?.[status]) ?? 0)])),
          },
        } : {}),
        requests: component.requests.slice(0, requestLimit(component)).map(requestFields),
      })),
    })),
  };
}

function measured(rows, key) {
  const known = rows.map((row) => row[key]).filter((value) => value !== null);
  return { total: known.length ? known.reduce((sum, value) => sum + value, 0) : null, measuredRequests: known.length };
}

function counts(components) {
  const requests = components.flatMap((component) => component.requests);
  return {
    logicalComponentCount: components.length,
    providerRequestCount: requests.length,
    providerRetryCount: requests.filter((row) => row.attempt > 1).length,
    semanticRepairCount: components.filter((item) => item.repairType).length,
    checkpointHits: components.filter((item) => item.checkpointStatus === 'hit').length,
    checkpointMisses: components.filter((item) => item.checkpointStatus === 'miss').length,
    checkpointInvalidations: components.filter((item) => item.checkpointStatus === 'invalidated').length,
    checkpointUnavailable: components.filter((item) => item.checkpointStatus === 'unavailable').length,
    avoidedProviderRequestsLowerBound: components.filter((item) => item.checkpointStatus === 'hit').length,
    accumulatedRequestMs: measured(requests, 'durationMs'),
    promptTokens: measured(requests, 'promptTokens'),
    generatedTokens: measured(requests, 'generatedTokens'),
  };
}

function summarize(run) {
  const components = run.stages.flatMap((stage) => stage.components);
  const lastStage = run.stages.at(-1);
  const failedComponent = lastStage?.components.find((item) => ['failed', 'cancelled', 'interrupted'].includes(item.status));
  return {
    ...run, ...counts(components),
    stages: run.stages.map((stage) => ({
      ...stage, ...counts(stage.components),
      components: stage.components.map((item) => ({
        ...item, ...counts([item]),
        ...(item.strategyRecovery ? { strategyRecovery: {
          ...item.strategyRecovery,
          providerRequestCount: item.requests.filter(({ phase }) => phase === 'semantic-repair').length,
        } } : {}),
      })),
    })),
    failedLocation: ['failed', 'cancelled', 'interrupted'].includes(run.status)
      ? { stage: lastStage?.status === run.status ? lastStage.stage : null, component: failedComponent?.component ?? null }
      : null,
    slowestComponents: run.stages.flatMap((stage) => stage.components
      .filter((item) => item.durationMs !== null)
      .map(({ component, durationMs }) => ({ stage: stage.stage, component, durationMs })))
      .sort((a, b) => b.durationMs - a.durationMs).slice(0, 5),
  };
}

function interrupt(run) {
  const scope = (row) => {
    if (row.status === 'running') Object.assign(row, { status: 'interrupted', failureCategory: 'INTERRUPTED' });
  };
  scope(run);
  run.observedInterruptedAt = new Date().toISOString();
  for (const stage of run.stages) {
    scope(stage);
    for (const component of stage.components) {
      scope(component);
      if (component.repairType && !component.repairOutcome) component.repairOutcome = 'interrupted';
      component.requests.forEach(scope);
    }
  }
}

class RunTelemetry {
  constructor(record, changed) {
    this.record = record;
    this.changed = changed;
    this.started = new WeakMap();
    this.started.set(record, performance.now());
  }

  open(extra) {
    const row = { ...timingFields({ startedAt: new Date().toISOString(), status: 'running' }), ...extra };
    this.started.set(row, performance.now());
    return row;
  }

  close(row, status, errorCode) {
    if (!row || row.status !== 'running') return;
    Object.assign(row, {
      endedAt: new Date().toISOString(), durationMs: Math.max(0, performance.now() - this.started.get(row)),
      status, failureCategory: status === 'completed' ? null : category(errorCode),
    });
  }

  startStage(stage) {
    if (this.record.status !== 'running' || !stages.has(stage) || this.record.stages.length >= stages.size) return;
    this.stage = this.open({ stage, components: [] });
    this.record.stages.push(this.stage);
    this.changed();
  }

  startComponent(component) {
    if (this.stage?.status !== 'running' || this.component?.status === 'running' || !id(component)) return;
    if (this.record.stages.reduce((total, row) => total + row.components.length, 0) >= maxComponents) {
      this.record.limited = true;
      this.changed();
      return;
    }
    this.component = this.open({ component, repairType: null, repairOutcome: null, requests: [] });
    this.stage.components.push(this.component);
    this.changed();
  }

  repair(type, outcome = null) {
    if (this.component?.status !== 'running') return;
    this.component.repairType = oneOf(repairTypes, type);
    this.component.repairOutcome = oneOf(repairOutcomes, outcome);
    this.changed();
  }

  validation(phase, diagnostics) {
    if (this.component?.status !== 'running' || !['initial', 'semantic-repair'].includes(phase)) return;
    this.component.validationIssues ??= { initial: [], 'semantic-repair': [] };
    this.component.validationIssues[phase] = safeScenarioCodes([...this.component.validationIssues[phase], ...diagnostics.map(({ code }) => code)]);
    this.component.validationFields ??= { initial: [], 'semantic-repair': [] };
    this.component.validationFields[phase] = safeFields([...this.component.validationFields[phase], ...diagnostics.map(({ path }) => path)]);
    this.changed();
  }

  checkpoint(status) {
    if (this.component?.status !== 'running' || !checkpointStatuses.has(status)) return;
    this.component.checkpointStatus = status;
    this.changed();
  }

  strategyRecovery(affectedStrategies) {
    if (this.component?.status !== 'running' || this.component.repairType !== 'strategy-rows') return;
    this.component.strategyRecovery = {
      affectedStrategies, checkpoints: Object.fromEntries([...checkpointStatuses].map((status) => [status, 0])),
    };
    this.changed();
  }

  strategyRecoveryCheckpoint(status) {
    const recovery = this.component?.status === 'running' && this.component.strategyRecovery;
    if (!recovery || !checkpointStatuses.has(status)) return;
    recovery.checkpoints[status] += 1;
    this.changed();
  }

  dispatch(event) {
    if (this.component?.status !== 'running') return;
    if (this.component.requests.length >= requestLimit(this.component)) {
      this.record.limited = true;
      this.changed();
      return;
    }
    const row = requestFields({
      startedAt: event.startedAt, status: 'running', model: event.model, attempt: event.attemptNumber,
      phase: typeof event.phase === 'string' && event.phase.endsWith('semantic-repair') ? 'semantic-repair' : 'initial',
    });
    this.component.requests.push(row);
    this.changed();
    return row;
  }

  receive(row, event) {
    if (row?.status !== 'running' || this.component?.status !== 'running' || !this.component.requests.includes(row)) return;
    Object.assign(row, requestFields({
      ...row, endedAt: event.timestamp, durationMs: event.requestDurationMs,
      status: event.errorCode === 'CANCELLED' ? 'cancelled' : event.errorCode ? 'failed' : 'completed',
      failureCategory: event.errorCode ? category(event.errorCode) : null,
      promptTokens: event.prompt_eval_count, generatedTokens: event.eval_count,
      promptEvaluationMs: nsToMs(event.prompt_eval_duration), generationMs: nsToMs(event.eval_duration),
      modelLoadingMs: nsToMs(event.load_duration), stopReason: event.done_reason,
    }));
    this.changed();
  }

  finishComponent(status = 'completed', errorCode) {
    const row = this.component;
    if (row?.status !== 'running') return;
    if (row.repairType && !row.repairOutcome) row.repairOutcome = status === 'completed' ? 'succeeded' : status;
    for (const request of row.requests) {
      if (request.status === 'running') Object.assign(request, { status: status === 'completed' ? 'interrupted' : status, failureCategory: category(errorCode ?? 'INTERRUPTED') });
    }
    this.close(row, status, errorCode);
    this.changed();
  }

  finishStage(status = 'completed', errorCode) {
    this.finishComponent(status, errorCode);
    this.close(this.stage, status, errorCode);
    this.changed();
  }

  finishRun(status, errorCode) {
    this.finishStage(status, errorCode);
    this.close(this.record, status, errorCode);
    this.changed();
  }
}

export class InferenceTelemetryStore {
  constructor(directory, { maxRuns = 32 } = {}) {
    this.directory = directory;
    this.file = path.join(directory, 'inference-telemetry.json');
    this.maxRuns = Number.isInteger(maxRuns) ? Math.min(32, Math.max(1, maxRuns)) : 32;
    this.runs = [];
  }

  async init() {
    try {
      if ((await fs.stat(this.file)).size > maxFileBytes) throw new Error('Oversized telemetry');
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (parsed.version !== 1 || !Array.isArray(parsed.runs) || parsed.runs.length > 32) throw new Error('Invalid telemetry');
      const runs = parsed.runs.map(cleanRun);
      if (!isDeepStrictEqual(parsed.runs, runs) || runs.some((row) => !row.decisionId || !row.runId || !row.status)) throw new Error('Invalid telemetry fields');
      const restarted = runs.filter((run) => run.status === 'running');
      restarted.forEach(interrupt);
      this.runs = runs.slice(-this.maxRuns);
      if (restarted.length || runs.length > this.maxRuns) { this.changed(); await this.flush(); }
    } catch (error) {
      if (error.code !== 'ENOENT') this.warn('Stored inference metrics could not be read.');
    }
    return this;
  }

  begin({ decisionId, runId, runNumber }) {
    if (!id(decisionId) || !id(runId) || !count(runNumber)) return null;
    if (this.runs.length === this.maxRuns) {
      const oldest = this.runs.findIndex((row) => row.status !== 'running');
      if (oldest < 0) return null;
      this.runs.splice(oldest, 1);
    }
    const row = cleanRun({
      startedAt: new Date().toISOString(), status: 'running', decisionId, runId, runNumber, stages: [],
    });
    this.runs.push(row);
    this.changed();
    return new RunTelemetry(row, () => this.changed());
  }

  forDecision(decisionId) {
    return this.runs.filter((row) => row.decisionId === decisionId).map((row) => summarize(structuredClone(row)));
  }

  warn(message) {
    if (this.warned) return;
    this.warned = true;
    try { console.warn('[forkcast-inference-telemetry]', message); } catch { /* Diagnostics are optional. */ }
  }

  changed() {
    this.dirty = true;
    if (this.pending) return;
    this.pending = this.persist().finally(() => {
      this.pending = null;
      if (this.dirty) this.changed();
    });
  }

  async persist() {
    while (this.dirty) {
      const temporary = `${this.file}.${randomUUID()}.tmp`;
      this.dirty = false;
      try {
        const content = JSON.stringify({ version: 1, runs: this.runs });
        if (Buffer.byteLength(content) > maxFileBytes) throw new Error('Telemetry storage limit reached');
        await fs.mkdir(this.directory, { recursive: true });
        await fs.writeFile(temporary, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        await atomicRename(temporary, this.file);
      } catch {
        await fs.rm(temporary, { force: true }).catch(() => {});
        this.warn('Inference metrics could not be saved.');
      }
    }
  }

  async flush() {
    while (this.pending) await this.pending;
  }
}
