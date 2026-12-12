const storageKey = 'forkcast.exploration';
const version = 1;
const runLimit = 12;
const sizeLimit = 120_000;
const runSizeLimit = 16_000;
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const safeKey = (key) => typeof key === 'string' && key.length > 0 && key.length <= 220 && !['__proto__', 'prototype', 'constructor'].includes(key);
const amount = (value) => Number.isFinite(value) && Math.abs(value) <= 1e12;
const score = (value) => amount(value) && value >= 0 && value <= 100;
const month = (value) => Number.isInteger(value) && value >= 1 && value <= 600;

const entries = (value, validate, limit) => Object.entries(object(value)).filter(([key, item]) => safeKey(key) && validate(item)).slice(-limit);
const numbers = (value, validate = amount, limit = 64) => Object.fromEntries(entries(value, validate, limit));

export function explorationRunKey(record) {
  return JSON.stringify([record.id, record.completedAt ?? record.updatedAt ?? null, record.integrityVersion ?? null]);
}

export function freshExploration() {
  return { priorities: { criteria: [], weights: {}, scores: {} }, assumptions: {} };
}

function sanitize(value) {
  const { priorities, assumptions } = object(value);
  const state = freshExploration();
  if (Array.isArray(priorities?.criteria)) {
    const criteria = priorities.criteria.flatMap((item) =>
      /^user:[a-f0-9-]{36}$/.test(item?.id) && typeof item.label === 'string' && item.label.trim()
        ? [{ id: item.id, label: item.label.trim().slice(0, 60) }] : []);
    state.priorities.criteria = [...new Map(criteria.map((item) => [item.id, item])).values()].slice(0, 8);
  }
  state.priorities.weights = numbers(priorities?.weights, score);
  const customIds = new Set(state.priorities.criteria.map(({ id }) => id));
  state.priorities.scores = Object.fromEntries(entries(priorities?.scores, (item) => item && typeof item === 'object' && !Array.isArray(item), 8)
    .filter(([key]) => customIds.has(key)).map(([key, item]) => [key, numbers(item, score, 12)]));
  state.assumptions = Object.fromEntries(entries(assumptions, (item) => item && typeof item === 'object' && !Array.isArray(item), 24)
    .map(([key, item]) => [key, {
      ...(month(item.horizon) ? { horizon: item.horizon } : {}),
      cash: numbers(item.cash, (value) => amount(value) && value >= 0, 40),
      targets: numbers(item.targets, amount, 24),
      measurements: numbers(item.measurements, amount, 24),
    }]));
  return state;
}

export function explorationHasChanges({ priorities, assumptions }) {
  return priorities.criteria.length > 0 || Object.keys(priorities.weights).length > 0 || Object.keys(assumptions).length > 0;
}

function storedRuns(storage) {
  const raw = storage.getItem(storageKey);
  if (!raw || raw.length > sizeLimit) return [];
  try {
    const data = JSON.parse(raw);
    if (data.version !== version || !Array.isArray(data.runs)) return [];
    return data.runs.filter((run) => safeKey(run?.key) && JSON.stringify(run).length <= runSizeLimit).slice(-runLimit);
  } catch { return []; }
}

export function loadExploration(storage, key) {
  try { return sanitize(storedRuns(storage).find((item) => item.key === key)?.state); }
  catch { return freshExploration(); }
}

export function saveExploration(storage, key, value) {
  try {
    const state = sanitize(value);
    const runs = storedRuns(storage).filter((item) => item.key !== key);
    if (explorationHasChanges(state)) {
      const run = { key, state };
      if (!safeKey(key) || JSON.stringify(run).length > runSizeLimit) return false;
      runs.push(run);
    }
    if (!runs.length) storage.removeItem(storageKey);
    else {
      const retained = runs.slice(-runLimit);
      let serialized = JSON.stringify({ version, runs: retained });
      while (serialized.length > sizeLimit) {
        retained.shift();
        serialized = JSON.stringify({ version, runs: retained });
      }
      storage.setItem(storageKey, serialized);
    }
    return true;
  } catch { return false; }
}
