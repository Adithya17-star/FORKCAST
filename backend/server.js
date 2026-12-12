import { SearxngResearch } from './research.js';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonStore } from './store.js';
import { InferenceTelemetryStore } from './inference-telemetry.js';
import { ComponentCheckpointStore } from './component-checkpoints.js';
import { OllamaClient } from './ollama.js';
import { DecisionOrchestrator } from './orchestrator.js';
import { validateDecisionInput, validateSettings } from './validation.js';
import { loadRuntimeConfig, projectRoot } from './config.js';

export function createApp({ store, ollama, orchestrator, telemetry = null, checkpoints = null } = {}) {
  const app = express();
  const localStore = store;
  const localOllama = ollama;
  const localOrchestrator = orchestrator;
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use('/api', (req, res, next) => {
    const host = req.get('host')?.toLowerCase();
    const origin = req.get('origin');
    if (!host || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(host) ||
        (origin && origin.toLowerCase() !== `http://${host}`) || req.get('sec-fetch-site') === 'cross-site') {
      return res.status(403).json({ error: 'Use the ForkCast interface on its loopback address.' });
    }
    res.set('Cross-Origin-Resource-Policy', 'same-origin');
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '32kb', strict: true, inflate: false }));

  app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'forkcast-api' }));
  app.get('/api/settings', async (_req, res, next) => {
    try {
      const settings = await localStore.getSettings();
      res.json({ ollamaBaseUrl: settings.ollamaBaseUrl, model: settings.model, style: settings.style, timeoutMs: settings.timeoutMs });
    } catch (error) { next(error); }
  });
  app.put('/api/settings', async (req, res, next) => {
    try {
      const validation = validateSettings(req.body);
      if (!validation.ok) return res.status(400).json({ error: validation.errors.join(' ') });
      const allowed = Object.fromEntries(['ollamaBaseUrl', 'model', 'style', 'timeoutMs'].filter((key) => req.body[key] !== undefined).map((key) => [key, key === 'ollamaBaseUrl' ? req.body[key].replace(/\/+$/, '') : req.body[key]]));
      const settings = await localStore.updateSettings(allowed);
      res.json({ ollamaBaseUrl: settings.ollamaBaseUrl, model: settings.model, style: settings.style, timeoutMs: settings.timeoutMs });
    } catch (error) { next(error); }
  });
  app.get('/api/ollama/status', async (_req, res) => res.json(await localOllama.status()));
  app.get('/api/ollama/models', async (_req, res) => {
    const status = await localOllama.status();
    res.status(status.connected ? 200 : 503).json({ models: status.models, connected: status.connected, error: status.error });
  });
  app.post('/api/ollama/test', async (_req, res) => {
    const result = await localOllama.testConnection();
    res.status(result.ok ? 200 : 503).json(result);
  });
  app.post('/api/decisions', async (req, res, next) => {
    const validation = validateDecisionInput(req.body);
    if (!validation.ok) return res.status(400).json({ error: validation.errors.join(' ') });
    try {
      const record = await localOrchestrator.start({ ...req.body, constraints: req.body.constraints ?? [], alternatives: req.body.alternatives ?? [] });
      res.status(202).json({ id: record.id, status: record.status, title: record.title });
    } catch (error) { next(error); }
  });
  app.post('/api/decisions/:id/rerun', async (req, res, next) => {
    const validation = validateDecisionInput(req.body);
    if (!validation.ok) return res.status(400).json({ error: validation.errors.join(' ') });

    try {
      const record = await localOrchestrator.rerun(req.params.id, {
        ...req.body,
        constraints: req.body.constraints ?? [],
        alternatives: req.body.alternatives ?? [],
      });

      if (!record) return res.status(404).json({ error: 'Decision not found.' });

      res.status(202).json({
        id: record.id,
        status: record.status,
        title: record.title,
      });
    } catch (error) {
      if (error.statusCode === 409) {
        return res.status(409).json({ error: error.message });
      }
      next(error);
    }
  });
  app.post('/api/decisions/:id/retry', async (req, res, next) => {
    try {
      const record = await localOrchestrator.retryFailedStage(req.params.id);
      if (!record) return res.status(404).json({ error: 'Decision not found.' });
      res.status(202).json({ id: record.id, status: record.status, title: record.title, currentStage: record.currentStage });
    } catch (error) {
      if (error.statusCode === 409) return res.status(409).json({ error: error.message });
      next(error);
    }
  });
  app.get('/api/decisions', async (req, res, next) => {
    try {
      const query = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : '';
      const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';
      const rows = await localStore.listDecisions(query);
      const decisions = rows.filter((r) => !statusFilter || r.status === statusFilter).slice(0, 100).map((r) => ({
        id: r.id, title: r.title, question: r.question, createdAt: r.createdAt, updatedAt: r.updatedAt,
        completedAt: r.completedAt ?? null, status: r.status, currentStage: r.currentStage,
        ...(r.assessment?.scenarioGaps?.length ? { partialEvidence: true } : {}),
        executiveSummary: r.report?.executiveSummary ?? null, error: r.error ?? null,
      }));
      res.json({ decisions });
    } catch (error) { next(error); }
  });
  app.get('/api/decisions/:id', async (req, res, next) => {
    try {
      const record = await localStore.getDecision(req.params.id);
      if (!record) return res.status(404).json({ error: 'Decision not found.' });
      const { checkpointLineage, ...publicRecord } = record;
      res.json(publicRecord);
    } catch (error) { next(error); }
  });
  app.get('/api/decisions/:id/performance', async (req, res, next) => {
    try {
      if (!await localStore.getDecision(req.params.id)) return res.status(404).json({ error: 'Decision not found.' });
      res.set('Cache-Control', 'no-store').json({ runs: telemetry?.forDecision(req.params.id) ?? [] });
    } catch (error) { next(error); }
  });
  app.get('/api/decisions/:id/events', (req, res) => {
    const id = req.params.id;
    const record = localOrchestrator.jobs.get(id)?.record;
    if (!record) return res.status(404).json({ error: 'No live analysis is available for this decision.' });
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const parsed = Number(req.get('last-event-id') ?? req.query.since ?? 0);
    localOrchestrator.attach(id, res, Number.isFinite(parsed) ? parsed : 0);
  });
  app.post('/api/decisions/:id/cancel', async (req, res) => {
    const cancelled = await localOrchestrator.cancel(req.params.id);
    if (!cancelled) return res.status(409).json({ error: 'This analysis is no longer running.' });
    res.json({ ok: true });
  });
  app.delete('/api/decisions/:id', async (req, res, next) => {
    try {
      const record = await localStore.getDecision(req.params.id);
      if (!record) return res.status(404).json({ error: 'Decision not found.' });
      if (record.status === 'running') return res.status(409).json({ error: 'Cancel the running analysis before deleting it.' });
      await localStore.deleteDecision(req.params.id);
      await checkpoints?.discardDecision(req.params.id);
      res.json({ ok: true });
    } catch (error) { next(error); }
  });

  const dist = path.join(projectRoot, 'dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    const indexHtml = fs.readFileSync(path.join(dist, 'index.html'));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => res
      .set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
      .type('html').send(indexHtml));
  }

  app.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    if (error instanceof SyntaxError && 'body' in error) return res.status(400).json({ error: 'Request body must be valid JSON.' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' });
    if (error.status === 415) return res.status(415).json({ error: 'Use an uncompressed JSON request.' });
    console.error('[forkcast-api]', error);
    res.status(500).json({ error: 'Unexpected server error. Check the server log for details.' });
  });
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = loadRuntimeConfig();
  const store = await new JsonStore(config.directory, config).init();
  const telemetry = await new InferenceTelemetryStore(store.directory).init();
  const checkpoints = await new ComponentCheckpointStore(store.directory).init();
  const ollama = new OllamaClient(() => store.getSettings());
  const research = new SearxngResearch(config.researchBaseUrl);
  const orchestrator = new DecisionOrchestrator({ store, ollama, research, telemetry, checkpoints });
  const app = createApp({ store, ollama, orchestrator, telemetry, checkpoints });
  const server = app.listen(config.port, '127.0.0.1', () => console.log(`FORKCAST API ready at http://127.0.0.1:${config.port}`));

  let shuttingDown = false;
  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    const jobs = [...orchestrator.jobs.values()];
    for (const job of jobs) void orchestrator.cancel(job.id);
    server.close(async () => {
      await Promise.allSettled(jobs.map((job) => job.execution));
      await telemetry.flush();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
