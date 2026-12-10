import { Agent } from 'undici';
export class OllamaError extends Error {
  constructor(message, code = 'OLLAMA_ERROR', status = 503) {
    super(message);
    this.name = 'OllamaError';
    this.code = code;
    this.status = status;
  }
}

function normalizedBase(value) { return value.replace(/\/+$/, ''); }
function canonicalModel(value) { return value.includes(':') ? value : `${value}:latest`; }

function responseObject(response) {
  const content = response?.message?.content;
  if (typeof content !== 'string') return { ok: false, code: 'OLLAMA_UNEXPECTED', content: '' };
  if (!content.trim()) return { ok: false, code: 'OLLAMA_EMPTY', content: '' };
  let candidate = content.trim().replace(/^\uFEFF/, '');
  const fenced = candidate.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) candidate = fenced[1].trim();

  const parseObject = (source) => {
    const value = JSON.parse(source);
    return value && typeof value === 'object' && !Array.isArray(value) ? { ok: true, value } : null;
  };
  try {
    const parsed = parseObject(candidate);
    if (parsed) return parsed;
    return { ok: false, code: 'OLLAMA_UNEXPECTED', content };
  } catch { /* Try one balanced object in case the model wrapped JSON in prose. */ }

  const start = candidate.indexOf('{');
  if (start < 0) return { ok: false, code: 'OLLAMA_UNEXPECTED', content };
  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let index = start; index < candidate.length; index += 1) {
    const char = candidate[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}' && --depth === 0) { end = index; break; }
  }
  if (end < 0) return { ok: false, code: response?.done_reason === 'length' ? 'OLLAMA_TRUNCATED' : 'OLLAMA_MALFORMED_JSON', content };
  const trailing = candidate.slice(end + 1).trim();
  if (trailing.includes('{')) return { ok: false, code: 'OLLAMA_UNEXPECTED', content };
  try {
    const parsed = parseObject(candidate.slice(start, end + 1));
    return parsed ?? { ok: false, code: 'OLLAMA_UNEXPECTED', content };
  } catch {
    return { ok: false, code: response?.done_reason === 'length' ? 'OLLAMA_TRUNCATED' : 'OLLAMA_MALFORMED_JSON', content };
  }
}

function isStrictJson(content) {
  if (typeof content !== 'string') return false;
  try {
    JSON.parse(content.trim().replace(/^\uFEFF/, ''));
    return true;
  } catch {
    return false;
  }
}

function responseKind(content) {
  if (typeof content !== 'string') return 'missing-content';
  const candidate = content.trim().replace(/^\uFEFF/, '');
  if (!candidate) return 'empty';
  try {
    const parsed = JSON.parse(candidate);
    if (Array.isArray(parsed)) return 'json-array';
    if (parsed && typeof parsed === 'object') return 'json-object';
    return `json-${parsed === null ? 'null' : typeof parsed}`;
  } catch { /* Classify without retaining response text. */ }
  if (candidate.startsWith('```')) return 'fenced-or-markdown';
  if (candidate.startsWith('{')) return 'object-like-text';
  if (candidate.startsWith('[')) return 'array-like-text';
  return 'non-json-text';
}

function responseTypeShape(value, schema, depth = 0) {
  if (depth > 5) return '[depth-limit]';
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return {
      type: 'array', length: value.length,
      items: value.slice(0, 12).map((item) => responseTypeShape(item, schema?.items, depth + 1)),
    };
  }
  if (typeof value !== 'object') return typeof value;
  const properties = {};
  for (const [key, childSchema] of Object.entries(schema?.properties ?? {})) {
    if (Object.hasOwn(value, key)) properties[key] = responseTypeShape(value[key], childSchema, depth + 1);
  }
  const allowed = schema?.properties ?? {};
  return { type: 'object', properties, unknownPropertyCount: Object.keys(value).filter((key) => !Object.hasOwn(allowed, key)).length };
}

function metric(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function reportTelemetry(callback, event) {
  try { callback?.(event); } catch { /* Telemetry must never affect inference. */ }
}

function retryPredict(initialPredict, failureCode, stage, phase) {
  if (failureCode !== 'OLLAMA_TRUNCATED') return initialPredict;
  if (stage === 'judge' && phase?.includes('summary')) {
    return Math.min(900, Math.max(initialPredict + 200, Math.ceil(initialPredict * 1.5)));
  }
  if (stage === 'devilsAdvocate') return Math.min(2400, initialPredict + 300);

  if (stage === 'revision') {
    const componentRules = [
      { prefix: 'revision-strategy-', increase: 200, maximum: 1000 },
      { prefix: 'revision-metadata-recommendation', increase: 100, maximum: 360 },
      { prefix: 'revision-metadata-evidence', increase: 120, maximum: 500 },
      { prefix: 'revision-metadata-criticism', increase: 120, maximum: 420 },
      { prefix: 'revision-challenge-resolutions', increase: 300, maximum: 1900 },
    ];
    const rule = componentRules.find((item) => phase?.startsWith(item.prefix));
    const increase = rule?.increase ?? 300;
    const maximum = Math.max(initialPredict, rule?.maximum ?? 2600);
    return Math.min(maximum, initialPredict + increase);
  }

  return Math.min(7000, Math.max(initialPredict + 800, Math.ceil(initialPredict * 1.5)));
}

function logParseFailure({ correlationId, runId, runNumber, segmentId, stage, phase, attemptNumber, model, response, parsed, requestDurationMs, numPredict }) {
  try {
    const content = typeof response?.message?.content === 'string' ? response.message.content : null;
    const allowedParseCodes = new Set(['OLLAMA_EMPTY', 'OLLAMA_MALFORMED_JSON', 'OLLAMA_TRUNCATED', 'OLLAMA_UNEXPECTED']);
    const event = {
      timestamp: new Date().toISOString(),
      stage,
      runId: typeof runId === 'string' ? runId : null,
      runNumber: Number.isInteger(runNumber) ? runNumber : null,
      segmentId: typeof segmentId === 'string' ? segmentId : null,
      phase,
      attemptNumber,
      num_predict: Number.isFinite(numPredict) ? numPredict : null,
      eval_count: metric(response?.eval_count),
      model,
      done_reason: typeof response?.done_reason === 'string' ? response.done_reason.slice(0, 40) : null,
      responseContentType: responseKind(content),
      responseLength: content === null ? null : content.length,
      parserCategory: allowedParseCodes.has(parsed?.code) ? parsed.code : 'OLLAMA_UNEXPECTED',
      generationDurationMs: metric(response?.eval_duration) === null ? null : response.eval_duration / 1_000_000,
      requestDurationMs: Number.isFinite(requestDurationMs) && requestDurationMs >= 0 ? requestDurationMs : null,
    };
    if (typeof correlationId === 'string' && /^[A-Za-z0-9._:-]{1,100}$/.test(correlationId)) {
      event.correlationId = correlationId;
    }
    console.warn('[forkcast-ollama-json-parse-failure]', JSON.stringify(event));
  } catch { /* Diagnostics must never affect inference. */ }
}

const responseErrors = {
  OLLAMA_EMPTY: 'Ollama returned an empty agent response after one retry.',
  OLLAMA_MALFORMED_JSON: 'Ollama returned malformed JSON after one structured retry.',
  OLLAMA_TRUNCATED: 'Ollama output was truncated at its token limit and remained incomplete after one retry.',
  OLLAMA_UNEXPECTED: 'Ollama did not return a single JSON object after one structured retry.',
};

function recoveryPrompt(prompt, issue, stage, phase) {
  const conciseDevilsAdvocate = stage === 'devilsAdvocate'
    ? ' Keep the Devil’s Advocate object compact: provide exactly one meaningful challenge for each supplied strategy ID, keep each narrative challenge field to one specific sentence of about 5–9 words, include at most three high-impact blindSpots and assumptionsToTest, and write alternativeInterpretation in one or two concise sentences.'
    : '';
  const conciseRevision = stage !== 'revision'
    ? ''
    : phase?.startsWith('revision-strategy-')
      ? ' Return only this one revised strategy object. Preserve its exact original ID; include a concise title, useful description, rationale, and tradeoffs. Do not return other strategies, objectives, metadata, or challenge resolutions.'
      : phase?.startsWith('revision-metadata-recommendation')
        ? ' Return only recommendedStrategyId and confidence. Use an authoritative allowed strategy ID and a numeric confidence from 0 to 1. Do not return other metadata, strategies, objectives, or challenge resolutions.'
        : phase?.startsWith('revision-metadata-evidence')
          ? ' Return only concise knownFacts and assumptions. Ground facts in supplied evidence, keep assumptions distinct, and do not invent evidence or return other fields.'
          : phase?.startsWith('revision-metadata-criticism')
            ? ' Return only a concise substantive responseToCriticism covering material revisions and remaining unresolved risk. Do not repeat challenge resolutions or return other fields.'
      : phase?.startsWith('revision-challenge-resolutions')
        ? ' Keep this response limited to challenge resolutions: resolve every exact supplied challengeId once, use disposition accepted or rejected, and provide one meaningful concise rationale for each. Do not include strategy or objective fields.'
        : ' Keep the revision concise but complete: preserve every required field and exact strategy and challenge IDs, copy the objectives exactly, use brief strategy descriptions and rationales, no more than two tradeoffs per strategy, and one concise rationale per challenge resolution.';
  return `${prompt}\n\nStructured-output retry: the previous response could not be used because ${issue}. Generate a fresh response from the original instructions and decision context. Return exactly one JSON object that follows the schema supplied in the request format. Include every required key, use the exact property names and enum values, preserve supplied strategy and challenge IDs, and do not use null in place of required values.${conciseDevilsAdvocate}${conciseRevision} Do not repeat or quote the unusable response. Do not include markdown or explanatory prose.`;
}

export class OllamaClient {
  constructor(settingsProvider, fetchImpl = fetch) {
    this.settingsProvider = settingsProvider;
    this.fetch = fetchImpl;
    this.dispatcher = new Agent({
      headersTimeout: 0,
      bodyTimeout: 0,
    });
  }

  async request(path, options = {}, { timeoutMs, signal, onDispatch, settingsSnapshot } = {}) {
    const settings = settingsSnapshot ?? await this.settingsProvider();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs ?? settings.timeoutMs ?? 120_000);
    const onAbort = () => controller.abort(signal.reason ?? new Error('cancelled'));
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    try {
      if (signal?.aborted) throw new OllamaError('Analysis cancelled.', 'CANCELLED', 499);
      const url = `${normalizedBase(settings.ollamaBaseUrl)}${path}`;
      onDispatch?.();
      const response = await this.fetch(url, {
        ...options,
        dispatcher: this.dispatcher,
        signal: controller.signal,
        headers: { 'content-type': 'application/json', ...options.headers },
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new OllamaError(`Ollama returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 280)}` : ''}`, 'OLLAMA_HTTP', 503);
      }
      const body = await response.json();
      if (controller.signal.aborted) throw controller.signal.reason;
      return body;
    } catch (error) {
      if (signal?.aborted) throw new OllamaError('Analysis cancelled.', 'CANCELLED', 499);
      if (error instanceof OllamaError) throw error;
      if (controller.signal.aborted) throw new OllamaError(`Ollama did not respond within ${Math.round((timeoutMs ?? 120_000) / 1000)} seconds. Check that the local service is running and try again.`, 'OLLAMA_TIMEOUT', 504);
      if (error instanceof SyntaxError) throw new OllamaError('Ollama returned an unreadable response.', 'OLLAMA_BAD_RESPONSE', 502);
      console.error('[forkcast-ollama-transport-error]', JSON.stringify({
      name: error?.name ?? 'UnknownError',
      code: error?.code ?? null,
      causeCode: error?.cause?.code ?? null,
      message: String(error?.message ?? 'Unknown error').slice(0, 500),
      causeMessage: String(error?.cause?.message ?? '').slice(0, 500),
      url: `${normalizedBase(settings.ollamaBaseUrl)}${path}`,
    }));

    throw new OllamaError('Cannot reach Ollama. Start Ollama locally and check the connection URL in Settings.', 'OLLAMA_UNAVAILABLE', 503);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async status() {
    const settings = await this.settingsProvider();
    try {
      const result = await this.request('/api/tags', {}, { timeoutMs: 5000 });
      const models = Array.isArray(result.models) ? result.models.map((model) => ({ name: model.name, size: model.size })) : [];
      return { connected: true, model: settings.model, modelAvailable: models.some((model) => canonicalModel(model.name ?? '') === canonicalModel(settings.model)), models };
    } catch (error) {
      return { connected: false, model: settings.model, modelAvailable: false, models: [], error: error.message };
    }
  }

  async modelDigest(settingsSnapshot, signal) {
    try {
      const result = await this.request('/api/tags', {}, { timeoutMs: 5000, signal, settingsSnapshot });
      const matches = (result.models ?? []).filter((model) =>
        canonicalModel(model.name ?? model.model ?? '') === canonicalModel(settingsSnapshot.model));
      const digest = matches[0]?.digest;
      return matches.length === 1 && typeof digest === 'string' && /^(?:sha256:)?[a-f0-9]{64}$/i.test(digest)
        ? digest.toLowerCase().replace(/^sha256:/, '') : null;
    } catch { return null; }
  }

  async testConnection() {
    const status = await this.status();
    if (!status.connected) return { ok: false, ...status };
    if (!status.modelAvailable) return { ok: false, ...status, error: `Ollama is reachable, but model “${status.model}” is not installed. Pull it with ollama pull ${status.model}.` };
    try {
      const probe = await this.request('/api/chat', {
        method: 'POST',
        body: JSON.stringify({
        model: status.model,
        think: false,
        messages: [{ role: 'user', content: 'Reply with the single word READY.' }],
        stream: false,
        options: { num_predict: 32 },
  }),
      }, { timeoutMs: 45_000 });
      if (typeof probe?.message?.content !== 'string' || !probe.message.content.trim()) {
        return { ok: false, ...status, error: `Ollama reached model “${status.model}”, but it returned an empty response.` };
      }
      return { ok: true, connected: true, model: status.model, modelAvailable: true };
    } catch (error) { return { ok: false, ...status, error: error.message }; }
  }

  async chatJSON(prompt, { signal, schema, numPredict, onRetry, onResponse, onRequestStart, onTelemetry, correlationId, runId, runNumber, segmentId, settingsSnapshot, stage = 'agent', phase = 'initial' } = {}) {
    const settings = settingsSnapshot ?? await this.settingsProvider();
    const initialPredict = numPredict ?? (settings.style === 'thorough' ? 2200 : settings.style === 'concise' ? 1200 : 1600);
    const baseTemperature = settings.style === 'thorough' ? 0.35 : settings.style === 'concise' ? 0.5 : 0.65;
    let previousFailure;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (signal?.aborted) throw new OllamaError('Analysis cancelled.', 'CANCELLED', 499);
      const requestPrompt = attempt === 0 ? prompt : recoveryPrompt(prompt, previousFailure.message, stage, phase);
      const requestedNumPredict = attempt === 0
        ? initialPredict
        : retryPredict(initialPredict, previousFailure?.code, stage, phase);
      const retryableTransportError = new Set(['OLLAMA_BAD_RESPONSE']);
      let response;
      let requestStarted = null;
      const onDispatch = () => {
        requestStarted = performance.now();
        reportTelemetry(onRequestStart, { startedAt: new Date().toISOString(), attemptNumber: attempt + 1, model: settings.model, phase });
      };
      try {
        response = await this.request('/api/chat', {
          method: 'POST',
          body: JSON.stringify({
            model: settings.model,
            think: false,
            messages: [
              { role: 'system', content: 'Return exactly one JSON object that satisfies the supplied JSON schema. Include all required keys, use exact types and enum values, preserve every supplied ID, and never substitute null for a required value. Do not return markdown or prose.' },
              { role: 'user', content: requestPrompt },
            ],
            format: schema ?? 'json',
            stream: false,
            options: {
              temperature: attempt === 0 ? baseTemperature : 0.1,
              num_predict: requestedNumPredict,
            },
          }),
          signal,
        }, { timeoutMs: settings.timeoutMs, signal, onDispatch, settingsSnapshot: settings });
      } catch (error) {
        const requestDurationMs = requestStarted === null ? null : Math.max(0, performance.now() - requestStarted);
        reportTelemetry(onTelemetry, {
          timestamp: new Date().toISOString(), runId, runNumber, segmentId,
          stage, phase, attemptNumber: attempt + 1, num_predict: requestedNumPredict, requestDurationMs,
          prompt_eval_count: null, eval_count: null, prompt_eval_duration: null,
          eval_duration: null, load_duration: null, total_duration: null,
          done_reason: null, tokensPerSecond: null, errorCode: error.code ?? 'OLLAMA_ERROR',
        });
        if (signal?.aborted || error.code === 'CANCELLED') throw error;
        if (error.code === 'OLLAMA_TIMEOUT') {
          const timeoutMs = settings.timeoutMs ?? 120_000;
          const retryContext = attempt > 0 && previousFailure?.message
            ? ` The retry was triggered because ${previousFailure.message}.`
            : '';
          throw new OllamaError(`${stage} inference attempt ${attempt + 1} (${phase}) timed out after ${Math.round(timeoutMs / 1000)} seconds.${retryContext}`, 'OLLAMA_TIMEOUT', 504);
        }
        if (attempt === 0 && retryableTransportError.has(error.code)) {
          previousFailure = { code: error.code, message: error.message };
          try { onRetry?.({ attempt: 1, reason: error.code }); } catch { /* Progress listeners must not affect inference. */ }
          continue;
        }
        throw error;
      }
      const requestDurationMs = requestStarted === null ? null : Math.max(0, performance.now() - requestStarted);
      const timestamp = new Date().toISOString();
      const promptEvalCount = metric(response?.prompt_eval_count);
      const evalCount = metric(response?.eval_count);
      const promptEvalDuration = metric(response?.prompt_eval_duration);
      const evalDuration = metric(response?.eval_duration);
      const tps = evalCount !== null && evalDuration !== null && evalDuration > 0
        ? evalCount * 1_000_000_000 / evalDuration
        : null;
      const parsed = responseObject(response);
      const failureCode = response?.done_reason === 'length'
        ? 'OLLAMA_TRUNCATED'
        : parsed.ok ? null : parsed.code;
      reportTelemetry(onTelemetry, {
        timestamp, runId, runNumber, segmentId,
        stage, phase, attemptNumber: attempt + 1, num_predict: requestedNumPredict, requestDurationMs,
        prompt_eval_count: promptEvalCount, eval_count: evalCount,
        prompt_eval_duration: promptEvalDuration, eval_duration: evalDuration,
        load_duration: metric(response?.load_duration), total_duration: metric(response?.total_duration),
        done_reason: typeof response?.done_reason === 'string' ? response.done_reason.slice(0, 40) : null,
        tokensPerSecond: tps, errorCode: failureCode,
      });
      if (failureCode) {
        logParseFailure({
          correlationId, runId, runNumber, segmentId, stage, phase, attemptNumber: attempt + 1, model: settings.model,
          response, parsed: { ...parsed, code: failureCode }, requestDurationMs, numPredict: requestedNumPredict,
        });
      }
      try {
        const content = typeof response?.message?.content === 'string' ? response.message.content : '';
        const requiredFieldsPresent = parsed.ok && Array.isArray(schema?.required)
          ? schema.required.every((field) => Object.hasOwn(parsed.value, field))
          : false;
        onResponse?.({
          attempt: attempt + 1,
          numPredict: requestedNumPredict,
          evalCount,
          requestDurationMs,
          doneReason: response?.done_reason ?? null,
          validJson: isStrictJson(content),
          responseKind: responseKind(content),
          parseCode: failureCode,
          contentLength: content.length,
          parsedObject: parsed.ok,
          typeShape: parsed.ok ? responseTypeShape(parsed.value, schema) : null,
          requiredFieldsPresent,
          content,
          parsedValue: parsed.ok ? parsed.value : null,
        });
      } catch { /* Diagnostics must never affect inference or workflow execution. */ }
      if (!failureCode) return parsed.value;

      previousFailure = {
        code: failureCode,
        message: failureCode === 'OLLAMA_TRUNCATED'
          ? 'the response was truncated'
          : failureCode === 'OLLAMA_EMPTY'
            ? 'the response was empty'
            : failureCode === 'OLLAMA_UNEXPECTED'
              ? 'the response was not a single JSON object'
              : 'the JSON response was malformed',
      };

      if (attempt === 0) {
        try {
          onRetry?.({ attempt: 1, reason: failureCode });
        } catch {
          /* Progress listeners must not affect inference. */
        }
        continue;
      }
      throw new OllamaError(responseErrors[failureCode] ?? 'Ollama returned an unusable structured response.', failureCode, 502);
    }
    throw new OllamaError('Ollama could not produce a usable structured response.', 'OLLAMA_BAD_RESPONSE', 502);
  }
}
