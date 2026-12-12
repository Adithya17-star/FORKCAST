import test from 'node:test';
import assert from 'node:assert/strict';
import { measurementCurrencyWarnings } from '../backend/measurement-guidance.js';
import { evaluateDecision } from '../backend/decision-integrity.js';
import { scenarioStrategyRepairs } from '../backend/scenario-consistency.js';
import { simulatorScenarioSchemaForType } from '../backend/agents/schemas.js';
import { workflowOutputIssues } from '../backend/validation.js';
import { SearxngResearch, publicResearchLookup } from '../backend/research.js';
import { assessmentMarkdown, assessmentViewData } from '../src/decision-assessment.js';
import { researchLinks, researchMarkdown, safeReportMarkdown } from '../src/research-report.js';

test('Simulator repairs map one or more affected rows to validated strategy IDs', () => {
  const schema = simulatorScenarioSchemaForType(['pilot', 'launch'], 'optimistic', { requireDetails: true });
  const output = { strategyOutcomes: [{ strategyId: 'pilot' }, { strategyId: 'launch' }] };
  const issue = (index, strategyId, field) => ({ code: 'outcome-detail', path: `output.strategyOutcomes[${index}].${field}`, strategyId });
  assert.deepEqual(scenarioStrategyRepairs(output, schema, [issue(0, 'pilot', 'outcome'), issue(0, 'pilot', 'assumptions')])[0].fields, ['outcome', 'assumptions']);
  assert.deepEqual(scenarioStrategyRepairs(output, schema, [issue(0, 'pilot', 'outcome'), issue(1, 'launch', 'outcome')])
    .map(({ strategyId }) => strategyId), ['pilot', 'launch']);
  assert.equal(scenarioStrategyRepairs(output, schema, [issue(0, 'launch', 'outcome')]), null);
  assert.equal(scenarioStrategyRepairs(output, schema, [issue(0, 'pilot', 'cashFlows')]), null);
});

test('strategy metadata IDs fail live validation while archived output remains readable', () => {
  const strategies = ['pilot-2026', 'fullLaunch', 'recommendedStrategyId', 'confidence', 'knownFacts']
    .map((id) => ({ id, title: 'Recorded row', description: 'Fixture description.', rationale: 'Recorded rationale.' }));
  const output = { strategies };
  assert.equal(workflowOutputIssues('strategist', output).filter((message) => /metadata/.test(message)).length, 3);
  assert.deepEqual(workflowOutputIssues('strategist', { strategies: strategies.slice(0, 2) }), []);
  assert.deepEqual(workflowOutputIssues('strategist', output, {}, { allowHistoricalStrategyRows: true }), []);
});

test('currency guidance suggests an evidenced currency and preserves recognized and custom units', () => {
  const input = { context: 'Starting capital: ₹10 lakh\nDecision horizon: six months',
    constraints: ['Minimum ending cash reserve: ₹2 lakh'], measures: {
      facts: [{ metric: 'latency', unit: 'frames', value: 3 }, { metric: 'monthly_revenue', unit: 'EUR', value: 500, month: 1 }],
      requirements: [{ id: 'reserve', label: 'Reserve', metric: 'cash_reserve', unit: 'INE', value: 200000, month: 6, kind: 'hard', operator: '>=' }],
    } };
  assert.deepEqual(measurementCurrencyWarnings(input), [{ group: 'requirements', index: 0, unit: 'INE', suggestedUnit: 'INR' }]);
  assert.equal(input.measures.requirements[0].unit, 'INE');
  input.measures.requirements[0].unit = 'USD';
  assert.deepEqual(measurementCurrencyWarnings(input), []);
});

test('finding presentation keeps strategy provenance and separates periods without editing saved evidence', () => {
  const assessment = evaluateDecision({ integrityVersion: 7 });
  assessment.findings = [[6, ['a']], [6, ['b']], [3, ['a']]].map(([month, strategyIds]) => ({
    stage: 'revision', code: 'cash_flow_unreconciled', message: `INR cash at month ${month}: Missing receipts.`, strategyIds,
  }));
  const view = assessmentViewData(assessment, (id) => id);
  assert.equal(view.findings.length, 2);
  assert.deepEqual(view.findings[0].strategyIds, ['a', 'b']);
  const markdown = assessmentMarkdown(view);
  assert.equal((markdown.match(/month 6: Missing receipts/g) ?? []).length, 1);
  assert.match(markdown, /Strategies: a, b/);
  assert.equal(assessment.findings.length, 3);
});

const connector = (addresses, options) => new Promise((resolve, reject) => {
  const lookup = publicResearchLookup(async (_host, requested) => {
    assert.deepEqual(requested, { all: true });
    return addresses;
  });
  lookup('research.example', options, (error, value, family) => error ? reject(error) : resolve({ value, family }));
});

test('public research DNS returns only checked socket addresses and rejects mixed or nonpublic answers', async () => {
  const publicRows = [{ address: '8.8.8.8', family: 4 }, { address: '2606:4700::1111', family: 6 }];
  assert.deepEqual(await connector(publicRows, { all: true }), { value: publicRows, family: undefined });
  assert.deepEqual(await connector(publicRows, { family: 6 }), { value: '2606:4700::1111', family: 6 });
  for (const address of ['127.0.0.1', '169.254.169.254', '10.0.0.3', 'fe80::1', '::ffff:127.0.0.1', 'fc00::1']) {
    await assert.rejects(connector([...publicRows, { address, family: address.includes(':') ? 6 : 4 }], { all: true }), /public addresses/);
  }
});

test('research sends public pages through the checked dispatcher and never follows redirects', async (t) => {
  const seen = [];
  const research = new SearxngResearch('http://127.0.0.1:8080', { request: async (url, options) => {
    seen.push({ url: String(url), options });
    if (seen.length === 1) return Response.json({ results: [
      { title: 'Loopback result', url: 'http://127.0.0.1/blocked' },
      { title: 'Public result', url: 'https://research.example/page' },
    ] });
    return new Response(null, { status: 302, headers: { Location: 'https://another.example/' } });
  } });
  t.after(() => research.dispatcher.close());
  const result = await research.search({ title: 'Fictional decision' });
  assert.equal(seen.length, 2);
  assert.equal(seen[0].options.redirect, 'error');
  assert.equal(seen[1].options.redirect, 'manual');
  assert.equal(seen[1].options.dispatcher, research.dispatcher);
  assert.equal(result.sources[0].contentStatus, 'redirect_not_followed');
});

test('research export reports actual source usage and keeps unsafe historical URLs inert', () => {
  const research = { status: 'available', note: 'One page retrieved.', sources: [
    { title: 'A public note', url: 'https://research.example/article', contentStatus: 'retrieved' },
    { title: 'Unsafe historic link', url: 'javascript:alert(1)', contentStatus: 'retrieval_failed' },
  ] };
  const markdown = safeReportMarkdown(researchMarkdown(research));
  assert.match(markdown, /External research was used/);
  assert.match(markdown, /https:\/\/research\.example\/article/);
  assert.doesNotMatch(markdown, /javascript:/i);
  assert.equal(researchLinks(research)[1].url, null);
  assert.match(safeReportMarkdown('<img src=x> ![a](https://research.example/a)'), /&lt;img.*\\!\[/);
});
