import test from 'node:test';
import assert from 'node:assert/strict';
import { OllamaClient, OllamaError } from '../backend/ollama.js';

const settings = async () => ({
  ollamaBaseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:3b', timeoutMs: 10_000, style: 'concise',
});
const jsonResponse = (value) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
const modelResponse = (content, done_reason = 'stop') => jsonResponse({ message: { content }, done_reason });
const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };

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
  const client = new OllamaClient(settings, async () => {
    calls += 1;
    return calls === 1 ? modelResponse('') : modelResponse('{"ok":true}');
  });
  assert.deepEqual(await client.chatJSON('Return JSON', { schema, numPredict: 100, onRetry: (event) => retries.push(event), onTelemetry: (event) => telemetry.push(event) }), { ok: true });
  assert.equal(calls, 2);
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
  assert.match(requests[1].messages[1].content, /JSON schema/);
  assert.match(requests[1].messages[1].content, /truncated/);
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
    return url.endsWith('/api/tags') ? jsonResponse({ models: [{ name: 'qwen2.5:3b' }] }) : modelResponse('');
  });
  const result = await client.testConnection();
  assert.equal(result.ok, false);
  assert.match(result.error, /empty response/i);
  assert.equal(calls, 2);
});
