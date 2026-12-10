import test from 'node:test';
import assert from 'node:assert/strict';
import { OllamaClient, OllamaError } from '../backend/ollama.js';
import { devilsAdvocateChallengeSchemaForStrategyIds, outputSchemas, revisionChallengeResolutionSchemaForIds, revisionCriticismResponseSchema, revisionEvidenceMetadataSchema, revisionRecommendationMetadataSchemaForStrategyIds, revisionStrategySchemaForId } from '../backend/agents/schemas.js';

const settings = async () => ({
  ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen3:4b', timeoutMs: 10_000, style: 'concise',
});
const jsonResponse = (value) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
const modelResponse = (content, done_reason = 'stop') => jsonResponse({ message: { content }, done_reason });
const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
const validDevilsAdvocateOutput = {
  challenges: [{
    challengeId: 'challenge-a', strategyId: 'strategy-a',
    weakness: 'The plan depends on steady weekly time.',
    failureCondition: 'Work demands remove the planned time.',
    counterargument: 'A smaller trial can still produce evidence.',
    mitigation: 'Review workload weekly and adjust scope.',
  }],
  blindSpots: ['Initial feedback may overrepresent familiar users.'],
  alternativeInterpretation: 'The core decision may be about preserving optionality while gathering evidence.',
  assumptionsToTest: ['The available weekly hours remain stable.'],
};

test('checkpoint identity requires an unambiguous immutable digest from local model metadata', async () => {
  const config = await settings();
  let models = [{ name: config.model, digest: `sha256:${'A'.repeat(64)}` }];
  const client = new OllamaClient(settings, async (url) => {
    assert.ok(url.endsWith('/api/tags'));
    return jsonResponse({ models });
  });
  assert.equal(await client.modelDigest(config), 'a'.repeat(64));
  models.push(structuredClone(models[0]));
  assert.equal(await client.modelDigest(config), null);
  models = [{ name: config.model, digest: 'mutable-tag' }];
  assert.equal(await client.modelDigest(config), null);
});

test('chatJSON accepts fenced JSON and a single JSON object surrounded by prose', async () => {
  for (const content of ['```json\n{"ok":true}\n```', 'Result follows: {"ok":true}']) {
    const client = new OllamaClient(settings, async () => modelResponse(content));
    assert.deepEqual(await client.chatJSON('Return JSON', { schema, numPredict: 100 }), { ok: true });
  }
});

test('chatJSON forwards a decision-specific enum schema through Ollama format', async () => {
  const judgeSchema = {
    type: 'object',
    properties: { recommendedStrategyId: { type: 'string', enum: ['strategy-a', 'strategy-b'] } },
    required: ['recommendedStrategyId'],
    additionalProperties: false,
  };
  let requestBody;
  const client = new OllamaClient(settings, async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return modelResponse('{"recommendedStrategyId":"strategy-a"}');
  });
  const result = await client.chatJSON('Choose an allowed strategy.', { schema: judgeSchema, numPredict: 40 });
  assert.deepEqual(requestBody.format, judgeSchema);
  assert.deepEqual(result, { recommendedStrategyId: 'strategy-a' });
});

test('chatJSON retries an empty response once and reports retry progress', async () => {
  let calls = 0;
  const retries = [];
  const telemetry = [];
  const requests = [];
  const client = new OllamaClient(settings, async (_url, options) => {
    requests.push(JSON.parse(options.body));
    calls += 1;
    return calls === 1 ? modelResponse('') : modelResponse('{"ok":true}');
  });
  assert.deepEqual(await client.chatJSON('Return JSON', { schema, numPredict: 100, onRetry: (event) => retries.push(event), onTelemetry: (event) => telemetry.push(event) }), { ok: true });
  assert.equal(calls, 2);
  assert.equal(requests[1].options.num_predict, requests[0].options.num_predict, 'empty output does not increase the generation cap');
  assert.deepEqual(retries, [{ attempt: 1, reason: 'OLLAMA_EMPTY' }]);
  assert.deepEqual(telemetry.map((event) => event.attemptNumber), [1, 2]);
});

test('chatJSON retries truncated JSON with a larger token budget and the schema', async () => {
  const requests = [];
  const client = new OllamaClient(settings, async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    return requests.length === 1 ? modelResponse('{"ok":', 'length') : modelResponse('{"ok":true}');
  });
  assert.deepEqual(await client.chatJSON('Return JSON', { schema, numPredict: 100 }), { ok: true });
  assert.equal(requests.length, 2);
  assert.ok(requests[1].options.num_predict > requests[0].options.num_predict);
  assert.match(requests[1].messages[1].content, /truncated/);
  assert.deepEqual(requests[1].format, requests[0].format);
});

test('Devil\'s Advocate truncation retry gets a bounded stage-specific increase and compact instructions', async () => {
  const requests = [];
  const devilSchema = outputSchemas.devilsAdvocate;
  const initialPrompt = 'Challenge strategies A and B, preserving the original decision context.';
  const client = new OllamaClient(settings, async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    return requests.length === 1
      ? modelResponse('{"challenges":', 'length')
      : modelResponse('{"challenges":[{"challengeId":"challenge-a","strategyId":"strategy-a","weakness":"Weakness.","failureCondition":"Failure.","counterargument":"Counterargument.","mitigation":"Mitigation."}],"blindSpots":[],"alternativeInterpretation":"Different interpretation.","assumptionsToTest":[]}');
  });

  await client.chatJSON(initialPrompt, { schema: devilSchema, numPredict: 1800, stage: 'devilsAdvocate' });

  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.num_predict, 1800);
  assert.equal(requests[1].options.num_predict, 2100, 'only the truncated DA retry receives the bounded increase');
  assert.deepEqual(requests[1].format, requests[0].format, 'the full strict schema remains attached to retry');
  assert.equal(requests[1].model, requests[0].model);
  assert.match(requests[1].messages[1].content, /Challenge strategies A and B, preserving the original decision context/);
  assert.match(requests[1].messages[1].content, /exactly one meaningful challenge for each supplied strategy ID/);
  assert.match(requests[1].messages[1].content, /each narrative challenge field to one specific sentence of about 5–9 words/);
  assert.match(requests[1].messages[1].content, /at most three high-impact blindSpots and assumptionsToTest/);
  assert.match(requests[1].messages[1].content, /alternativeInterpretation in one or two concise sentences/);
});

test('truncated Devil\'s Advocate segment retries with run and segment telemetry, then recovers', async () => {
  const requests = [];
  const telemetry = [];
  const schema = devilsAdvocateChallengeSchemaForStrategyIds(['option-a', 'option-b']);
  const validSegment = {
    challenges: ['option-a', 'option-b'].map((strategyId) => ({
      strategyId, weakness: 'A concise weakness.', failureCondition: 'A clear failure condition.',
      counterargument: 'A fair counterargument.', mitigation: 'A practical mitigation.',
    })),
  };
  const responses = [
    jsonResponse({ message: { content: '{"challenges":[' }, done_reason: 'length', eval_count: 940 }),
    jsonResponse({ message: { content: JSON.stringify(validSegment) }, done_reason: 'stop', eval_count: 620 }),
  ];
  const client = new OllamaClient(settings, async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return responses.shift();
  });

  assert.deepEqual(await client.chatJSON('Challenge only these two strategies.', {
    schema, numPredict: 940, stage: 'devilsAdvocate', phase: 'devilsAdvocate-challenges-01-initial',
    runId: 'run-correlation-2', runNumber: 2, segmentId: 'challenges-01',
    onTelemetry: (event) => telemetry.push(event),
  }), validSegment);
  assert.deepEqual(requests.map((request) => request.options.num_predict), [940, 1240]);
  assert.deepEqual(requests[0].format, schema);
  assert.deepEqual(requests[1].format, schema);
  assert.equal(requests[0].model, requests[1].model);
  assert.equal(requests[1].messages[1].content.includes('original instructions and decision context'), true);
  assert.deepEqual(telemetry.map((event) => event.eval_count), [940, 620]);
  assert.deepEqual(telemetry.map((event) => event.num_predict), [940, 1240]);
  assert.deepEqual(telemetry.map((event) => event.done_reason), ['length', 'stop']);
  assert.ok(telemetry.every((event) => event.runId === 'run-correlation-2' && event.runNumber === 2 && event.segmentId === 'challenges-01'));
  assert.ok(telemetry.every((event) => typeof event.timestamp === 'string' && Number.isFinite(Date.parse(event.timestamp))));
});

test('done_reason length overrides an unexpected parser category and remains a truncation failure', async () => {
  const requests = [];
  const retries = [];
  const client = new OllamaClient(settings, async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return requests.length === 1
      ? modelResponse('{"challenges":', 'length')
      : modelResponse('{} {', 'length');
  });

  await assert.rejects(client.chatJSON('Return a complete Devil\'s Advocate object.', {
    schema: outputSchemas.devilsAdvocate, numPredict: 1800, stage: 'devilsAdvocate',
    onRetry: (event) => retries.push(event),
  }), (error) => {
    assert.equal(error.code, 'OLLAMA_TRUNCATED');
    assert.match(error.message, /truncated at its token limit/i);
    return true;
  });

  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map((request) => request.options.num_predict), [1800, 2100]);
  assert.deepEqual(retries, [{ attempt: 1, reason: 'OLLAMA_TRUNCATED' }]);
});

test('chatJSON accepts a complete schema-valid Devil\'s Advocate response', async () => {
  const client = new OllamaClient(settings, async () => modelResponse(JSON.stringify(validDevilsAdvocateOutput), 'stop'));
  assert.deepEqual(await client.chatJSON('Return a complete Devil\'s Advocate object.', {
    schema: outputSchemas.devilsAdvocate, stage: 'devilsAdvocate', numPredict: 1800,
  }), validDevilsAdvocateOutput);
});

test('done_reason length is retried even when the content parses as a complete Devil\'s Advocate object', async () => {
  const requests = [];
  const client = new OllamaClient(settings, async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return requests.length === 1
      ? modelResponse(JSON.stringify(validDevilsAdvocateOutput), 'length')
      : modelResponse(JSON.stringify(validDevilsAdvocateOutput), 'stop');
  });

  assert.deepEqual(await client.chatJSON('Return a complete Devil\'s Advocate object.', {
    schema: outputSchemas.devilsAdvocate, stage: 'devilsAdvocate', numPredict: 1800,
  }), validDevilsAdvocateOutput);
  assert.equal(requests.length, 2, 'an output-limit stop is not accepted as final, even if it happens to parse');
  assert.deepEqual(requests.map((request) => request.options.num_predict), [1800, 2100]);
});

test('Revision truncation retry keeps its output cap and preserves mandatory handoffs', async () => {
  const requests = [];
  const revisionSchema = revisionStrategySchemaForId('alpha');
  const client = new OllamaClient(settings, async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    return requests.length === 1
      ? modelResponse('{"strategies":', 'length')
      : modelResponse('{"ok":true}');
  });
  const originalPrompt = 'Revise only original strategy alpha. Objectives are assembled from authoritative source data in application code.';

  await client.chatJSON(originalPrompt, { schema: revisionSchema, numPredict: 500, stage: 'revision', phase: 'revision-strategy-1-initial' });

  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.num_predict, 500);
  assert.equal(requests[1].options.num_predict, 700, 'a strategy retry gets a bounded 200-token increase');
  assert.deepEqual(requests[1].format, requests[0].format);
  assert.deepEqual(requests[1].format.properties.id.enum, ['alpha']);
  assert.match(requests[1].messages[1].content, /Revise only original strategy alpha/);
  assert.match(requests[1].messages[1].content, /Return only this one revised strategy object/);
  assert.doesNotMatch(requests[1].messages[1].content, /one concise rationale per challenge resolution/);
});

test('Revision challenge-resolution truncation retry retains exact challenge coverage schema and cap', async () => {
  const requests = [];
  const resolutionSchema = revisionChallengeResolutionSchemaForIds(['challenge-a', 'challenge-b']);
  const client = new OllamaClient(settings, async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return requests.length === 1
      ? modelResponse('{"challengeResolutions":[', 'length')
      : modelResponse('{"challengeResolutions":[]}');
  });
  const prompt = 'Resolve challenge-a and challenge-b exactly once using accepted or rejected and meaningful rationales.';
  await client.chatJSON(prompt, { schema: resolutionSchema, numPredict: 470, stage: 'revision', phase: 'revision-challenge-resolutions-initial' });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].options.num_predict, 770);
  assert.deepEqual(requests[1].format, requests[0].format);
  assert.deepEqual(requests[1].format.properties.challengeResolutions.items.properties.challengeId.enum, ['challenge-a', 'challenge-b']);
  assert.match(requests[1].messages[1].content, /Resolve challenge-a and challenge-b exactly once/);
  assert.match(requests[1].messages[1].content, /Keep this response limited to challenge resolutions/);
});

test('Revision metadata truncation retries stay specific to each small component schema', async () => {
  const components = [
    {
      phase: 'revision-metadata-recommendation-initial',
      schema: revisionRecommendationMetadataSchemaForStrategyIds(['alpha', 'beta']),
      content: { recommendedStrategyId: 'alpha', confidence: 0.7 },
      instruction: /Return only recommendedStrategyId and confidence/,
      budget: 180, retryBudget: 280,
    },
    {
      phase: 'revision-metadata-evidence-initial',
      schema: revisionEvidenceMetadataSchema(),
      content: { knownFacts: ['A supplied fact'], assumptions: ['A testable assumption'] },
      instruction: /Return only concise knownFacts and assumptions/,
      budget: 220, retryBudget: 340,
    },
    {
      phase: 'revision-metadata-criticism-initial',
      schema: revisionCriticismResponseSchema(),
      content: { responseToCriticism: 'The revised option adds a checkpoint; timing remains uncertain.' },
      instruction: /Return only a concise substantive responseToCriticism/,
      budget: 180, retryBudget: 300,
    },
  ];

  for (const component of components) {
    const requests = [];
    const client = new OllamaClient(settings, async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return requests.length === 1
        ? modelResponse('{', 'length')
        : modelResponse(JSON.stringify(component.content));
    });
    await client.chatJSON('Generate this isolated Revision metadata component.', {
      schema: component.schema, numPredict: component.budget,
      stage: 'revision', phase: component.phase,
    });
    assert.equal(requests.length, 2);
    assert.equal(requests[0].options.num_predict, component.budget);
    assert.equal(requests[1].options.num_predict, component.retryBudget);
    assert.deepEqual(requests[1].format, requests[0].format);
    assert.match(requests[1].messages[1].content, component.instruction);
  }
});

test('structured retry retains the original schema but does not echo malformed model output', async () => {
  const requests = [];
  const malformed = 'Explanation {"privateSentinel":"do-not-repeat"} followed by {"secondObject":true}';
  const client = new OllamaClient(settings, async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return requests.length === 1 ? modelResponse(malformed) : modelResponse('{"ok":true}');
  });

  assert.deepEqual(await client.chatJSON('Return only the decision JSON.', { schema, numPredict: 100 }), { ok: true });
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].format, schema, 'the second provider attempt keeps the full schema in format');
  assert.equal(requests[1].options.num_predict, requests[0].options.num_predict, 'unexpected output does not increase the generation cap');
  assert.match(requests[1].messages[1].content, /structured-output retry/i);
  assert.match(requests[1].messages[1].content, /original instructions and decision context/i);
  assert.doesNotMatch(requests[1].messages[1].content, /privateSentinel|secondObject|do-not-repeat/);
  assert.doesNotMatch(requests[1].messages[1].content, /Required JSON schema/);
});

test('timeout on a structured retry reports the trigger and does not increase its output cap', async () => {
  const requests = [];
  const telemetry = [];
  const client = new OllamaClient(settings, async (_url, options) => {
    requests.push(JSON.parse(options.body));
    if (requests.length === 1) return modelResponse('[{"ok":true}]');
    throw new OllamaError('mock timeout', 'OLLAMA_TIMEOUT', 504);
  });

  await assert.rejects(client.chatJSON('Return JSON', {
    schema, numPredict: 2100, stage: 'devilsAdvocate', onTelemetry: (event) => telemetry.push(event),
  }), (error) => {
    assert.equal(error.code, 'OLLAMA_TIMEOUT');
    assert.match(error.message, /devilsAdvocate inference attempt 2 \(initial\) timed out after 10 seconds/i);
    assert.match(error.message, /retry was triggered because the response was not a single JSON object/i);
    return true;
  });

  assert.equal(requests.length, 2, 'a timeout on the retry is not retried again');
  assert.equal(requests[0].options.num_predict, 2100);
  assert.equal(requests[1].options.num_predict, 2100);
  assert.deepEqual(telemetry.map((event) => event.attemptNumber), [1, 2]);
  assert.equal(telemetry[1].errorCode, 'OLLAMA_TIMEOUT');
});

test('chatJSON retries unexpected responses and does not accept arrays as agent objects', async () => {
  let calls = 0;
  const client = new OllamaClient(settings, async () => {
    calls += 1;
    return calls === 1 ? modelResponse('[{"ok":true}]') : modelResponse('{"ok":true}');
  });
  assert.deepEqual(await client.chatJSON('Return JSON', { schema }), { ok: true });
  assert.equal(calls, 2);
});

test('JSON parse failures log bounded per-attempt metadata without response or prompt content', async () => {
  const diagnostics = [];
  const originalWarn = console.warn;
  console.warn = (prefix, event) => {
    if (prefix === '[forkcast-ollama-json-parse-failure]') diagnostics.push(JSON.parse(event));
  };
  const responses = [
    jsonResponse({
      message: { content: 'private initial response sentinel' }, done_reason: 'stop',
      eval_duration: 250_000_000,
    }),
    jsonResponse({
      message: { content: '[{"secret":"retry response sentinel"}]' }, done_reason: 'length',
      eval_count: 42, eval_duration: 512_000_000,
    }),
  ];
  const client = new OllamaClient(settings, async () => responses.shift());

  try {
    await assert.rejects(client.chatJSON('private prompt sentinel', {
      schema, stage: 'devilsAdvocate', phase: 'devilsAdvocate-challenges-02-initial', correlationId: 'decision-123',
      runId: 'run-private-test', runNumber: 3, segmentId: 'challenges-02', numPredict: 500,
    }), (error) => error.code === 'OLLAMA_TRUNCATED');
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(diagnostics.length, 2, 'each rejected provider response is logged once');
  assert.equal(diagnostics[1].runId, 'run-private-test');
  assert.equal(diagnostics[1].runNumber, 3);
  assert.equal(diagnostics[1].segmentId, 'challenges-02');
  assert.equal(diagnostics[1].num_predict, 500);
  assert.equal(diagnostics[1].eval_count, 42);
  assert.equal(diagnostics[1].phase, 'devilsAdvocate-challenges-02-initial');
  assert.ok(Number.isFinite(Date.parse(diagnostics[1].timestamp)));
  assert.deepEqual(diagnostics.map((event) => event.attemptNumber), [1, 2]);
  assert.deepEqual(diagnostics.map((event) => event.model), ['qwen3:4b', 'qwen3:4b']);
  assert.deepEqual(diagnostics.map((event) => event.done_reason), ['stop', 'length']);
  assert.deepEqual(diagnostics.map((event) => event.responseContentType), ['non-json-text', 'json-array']);
  assert.deepEqual(diagnostics.map((event) => event.responseLength), [
    'private initial response sentinel'.length,
    '[{"secret":"retry response sentinel"}]'.length,
  ]);
  assert.deepEqual(diagnostics.map((event) => event.parserCategory), ['OLLAMA_UNEXPECTED', 'OLLAMA_TRUNCATED']);
  assert.deepEqual(diagnostics.map((event) => event.generationDurationMs), [250, 512]);
  for (const event of diagnostics) {
    assert.equal(event.correlationId, 'decision-123');
    assert.equal(event.stage, 'devilsAdvocate');
    assert.equal(event.phase, 'devilsAdvocate-challenges-02-initial');
    assert.ok(Number.isFinite(event.requestDurationMs));
  }
  const serializedDiagnostics = JSON.stringify(diagnostics);
  assert.doesNotMatch(serializedDiagnostics, /private prompt sentinel|private initial response sentinel|retry response sentinel|secret/);
});

test('JSON parse diagnostic logging failures do not interrupt a successful retry', async () => {
  const originalWarn = console.warn;
  console.warn = () => { throw new Error('diagnostic sink unavailable'); };
  let calls = 0;
  const client = new OllamaClient(settings, async () => {
    calls += 1;
    return calls === 1 ? modelResponse('not an object') : modelResponse('{"ok":true}');
  });

  try {
    assert.deepEqual(await client.chatJSON('Return JSON', { schema }), { ok: true });
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(calls, 2);
});

test('chatJSON retries an unusable Ollama HTTP JSON envelope once', async () => {
  let calls = 0;
  const client = new OllamaClient(settings, async () => {
    calls += 1;
    return calls === 1 ? new Response('{broken', { status: 200 }) : modelResponse('{"ok":true}');
  });
  assert.deepEqual(await client.chatJSON('Return JSON', { schema }), { ok: true });
  assert.equal(calls, 2);
});

test('chatJSON does not retry timeouts and identifies the stage and inference attempt', async () => {
  let calls = 0;
  const telemetry = [];
  const client = new OllamaClient(settings, async () => {
    calls += 1;
    throw new OllamaError('Timed out', 'OLLAMA_TIMEOUT', 504);
  });
  await assert.rejects(client.chatJSON('Return JSON', { schema, numPredict: 100, stage: 'simulator', onTelemetry: (event) => telemetry.push(event) }), (error) => {
    assert.equal(error.code, 'OLLAMA_TIMEOUT');
    assert.match(error.message, /simulator inference attempt 1 \(initial\) timed out after 10 seconds/i);
    return true;
  });
  assert.equal(calls, 1);
  assert.equal(telemetry.length, 1);
  assert.equal(telemetry[0].attemptNumber, 1);
  assert.equal(telemetry[0].errorCode, 'OLLAMA_TIMEOUT');
  assert.equal(telemetry[0].eval_count, null);
});

test('chatJSON reports available Ollama metrics and calculates tokens per second only with usable measurements', async () => {
  const telemetry = [];
  const client = new OllamaClient(settings, async () => jsonResponse({
    message: { content: '{"ok":true}' }, done_reason: 'stop',
    prompt_eval_count: 120, eval_count: 40, prompt_eval_duration: 2_000_000_000,
    eval_duration: 4_000_000_000, load_duration: 500_000_000, total_duration: 7_000_000_000,
  }));
  assert.deepEqual(await client.chatJSON('Return JSON', { schema, stage: 'analyst', onTelemetry: (event) => telemetry.push(event) }), { ok: true });
  assert.equal(telemetry.length, 1);
  assert.equal(telemetry[0].stage, 'analyst');
  assert.equal(telemetry[0].prompt_eval_count, 120);
  assert.equal(telemetry[0].eval_count, 40);
  assert.equal(telemetry[0].prompt_eval_duration, 2_000_000_000);
  assert.equal(telemetry[0].eval_duration, 4_000_000_000);
  assert.equal(telemetry[0].load_duration, 500_000_000);
  assert.equal(telemetry[0].total_duration, 7_000_000_000);
  assert.equal(telemetry[0].tokensPerSecond, 10);
  assert.ok(telemetry[0].requestDurationMs >= 0);
});

test('missing Ollama metrics and telemetry callback failures do not affect inference', async () => {
  const telemetry = [];
  const client = new OllamaClient(settings, async () => modelResponse('{"ok":true}'));
  assert.deepEqual(await client.chatJSON('Return JSON', { schema, onTelemetry: (event) => { telemetry.push(event); throw new Error('log sink unavailable'); } }), { ok: true });
  assert.equal(telemetry.length, 1);
  for (const key of ['prompt_eval_count', 'eval_count', 'prompt_eval_duration', 'eval_duration', 'load_duration', 'total_duration', 'tokensPerSecond']) {
    assert.equal(telemetry[0][key], null, `${key} should be null when Ollama omits it`);
  }
});

test('chatJSON returns a meaningful bounded failure after a second malformed response', async () => {
  let calls = 0;
  const client = new OllamaClient(settings, async () => { calls += 1; return modelResponse('{"ok":'); });
  await assert.rejects(client.chatJSON('Return JSON', { schema }), (error) => {
    assert.equal(error.code, 'OLLAMA_MALFORMED_JSON');
    assert.match(error.message, /after one structured retry/i);
    return true;
  });
  assert.equal(calls, 2);
});

test('chatJSON distinguishes a missing message envelope from an empty model response', async () => {
  let calls = 0;
  const client = new OllamaClient(settings, async () => { calls += 1; return jsonResponse({}); });
  await assert.rejects(client.chatJSON('Return JSON', { schema }), (error) => error.code === 'OLLAMA_UNEXPECTED');
  assert.equal(calls, 2);
});

test('chatJSON preserves cancellation and does not call Ollama after an already-aborted signal', async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const client = new OllamaClient(settings, async () => { calls += 1; return modelResponse('{"ok":true}'); });
  await assert.rejects(client.chatJSON('Return JSON', { schema, signal: controller.signal }), (error) => error.code === 'CANCELLED');
  assert.equal(calls, 0);
});

test('connection probe rejects an HTTP-success response with no generated content', async () => {
  let calls = 0;
  const client = new OllamaClient(settings, async (url) => {
    calls += 1;
    return url.endsWith('/api/tags') ? jsonResponse({ models: [{ name: 'qwen3:4b' }] }) : modelResponse('');
  });
  const result = await client.testConnection();
  assert.equal(result.ok, false);
  assert.match(result.error, /empty response/i);
  assert.equal(calls, 2);
});
