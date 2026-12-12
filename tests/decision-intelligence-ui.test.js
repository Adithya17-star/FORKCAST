import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { intelligenceFixtures } from './support/decision-intelligence.js';
import { matrixEvidence, weightedMatrix } from '../src/decision-matrix.js';
import { freshExploration } from '../src/exploration-storage.js';
import { reportMarkdown } from '../src/api.js';

test('decision intelligence renders named controls, scoped table headers and the legacy empty state', async (t) => {
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null }, logLevel: 'silent' });
  t.after(() => vite.close());
  const [{ default: Workspace, Matrix }, { default: WhatIf }, { default: Comparison }] = await Promise.all([
    vite.ssrLoadModule('/src/DecisionIntelligence.jsx'),
    vite.ssrLoadModule('/src/DecisionWhatIf.jsx'),
    vite.ssrLoadModule('/src/DecisionComparison.jsx'),
  ]);
  const [financial, nonFinancial, legacy] = intelligenceFixtures();
  const exploration = freshExploration();
  exploration.priorities.criteria = [{ id: 'user:criterion', label: 'Training' }];
  const matrix = weightedMatrix(matrixEvidence(financial), exploration.priorities);
  const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
  const overview = render(Workspace, { record: financial });
  assert.match(overview, /<nav[^>]+aria-label="Decision intelligence views"/);
  assert.match(overview, /<button[^>]*aria-pressed="true"[^>]*>Overview/);
  const weights = render(Matrix, { result: matrix, priorities: exploration.priorities });
  assert.match(weights, /aria-label="Training score for Limited pilot"/);
  assert.match(weights, /<th scope="row">Limited pilot/);
  assert.match(weights, /<p[^>]*role="status"/);
  assert.match(weights, /tabindex="0"[^>]*aria-label="Scrollable weighted scores"/);
  const props = (record) => ({ record, settings: {}, strategies: matrixEvidence(record).strategies });
  assert.match(render(WhatIf, props(nonFinancial)), /Measurement for Response time limit \(ms\)/);
  assert.doesNotMatch(render(WhatIf, props(nonFinancial)), /Starting capital/);
  assert.match(render(WhatIf, props(legacy)), /no structured requirements or cash-flow inputs/);
  const comparison = render(Comparison, { record: financial, matrix, adjusted: true });
  assert.match(comparison, /Original Analyst ranking.*Exploratory ranking/);
  const note = 'The 15,000 INR increase from the revised 190,000 INR needs a matching quantified explanation.';
  assert.ok(comparison.includes(note));
  assert.ok(reportMarkdown(financial).includes(note));
  assert.doesNotMatch(reportMarkdown(financial), /Exploratory ranking|Training/);
});
