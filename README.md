# FORKCAST

FORKCAST is a local-first decision intelligence workspace. Give it a complex choice and six sequential Ollama calls produce a strategy, an option analysis, a challenge, a revised strategy, three scenarios, and a final recommendation. The five specialist roles are Strategist, Analyst, Devil's Advocate, Simulator, and Orchestrator.

All inference runs through your Ollama service. Decision records, stage outputs, settings, and reports are stored locally in `data/forkcast.json`. FORKCAST does not perform web research and labels model-generated assumptions and scenarios as such.

## Requirements

- Node.js 20 or newer and npm
- [Ollama](https://ollama.com/download)
- About 2–3 GB of available memory for the default `qwen2.5:3b` model (model size varies by quantization)

## Install and run

From the FORKCAST workspace:

```powershell
npm install
ollama pull qwen2.5:3b
npm run dev
```

Open <http://127.0.0.1:5173>. The Vite development server proxies `/api` requests to the Express backend at `http://127.0.0.1:3001`.

Ollama normally starts in the background after installation. If it is not running, start the Ollama application or run `ollama serve` in another terminal. FORKCAST also reports connection and missing-model problems in Settings.

Optional server configuration can be set by copying `.env.example` to `.env` and adjusting its values. The defaults use the loopback Ollama endpoint, `qwen2.5:3b`, and a five-minute per-call timeout. `.env` is ignored by Git.

## Use FORKCAST

1. In **Settings**, test the Ollama connection and select an installed model. The default is `qwen2.5:3b`.
2. Select **New decision**, add a title and question, and include context, goals, constraints, or options when useful.
3. Watch the six live stages. You can cancel a run; completed stage outputs remain saved.
4. Review the decision fork map and final report. Export Markdown or use **Print / Save PDF** in the report tools.
5. Reopen, search, filter, or delete records from **Decision history**.

## Ollama setup and troubleshooting

Check the local service and installed models with:

```powershell
ollama --version
ollama list
```

If `ollama list` cannot connect, start the Ollama application or run `ollama serve`. If `qwen2.5:3b` is missing, run `ollama pull qwen2.5:3b`. In FORKCAST Settings, use **Discover models**, choose an installed model, and run **Test connection**. The default API address is `http://127.0.0.1:11434`; change it there if your Ollama service listens elsewhere.

For timeouts on slower hardware, raise `OLLAMA_TIMEOUT_MS` in `.env` (the default is 300,000 ms, or five minutes, per model call). Larger models can need more memory and longer generation times. A missing-model error includes the corresponding `ollama pull` command. The server does not download models automatically.

## Production build and server

```powershell
npm run build
npm start
```

The production server serves the compiled client and API from `http://127.0.0.1:3001`.

## Tests

```powershell
npm test
```

Tests cover request and model-output validation, JSON persistence and recovery, orchestration stage order and handoffs, cancellation, and API routes. They use a local fake inference client; run a real decision from the UI with Ollama to verify the installed model and hardware.

## Local data and privacy

The default store is `data/forkcast.json`; set `DATA_DIR` to use another location. Writes use a temporary file followed by an atomic rename. Invalid data is quarantined as `forkcast.json.invalid-<timestamp>` and a clean store is initialized. A run interrupted by a server restart is marked `interrupted`. The server listens on `127.0.0.1` by default. The browser receives only the Ollama settings needed by the Settings page, never environment variables or arbitrary server configuration.

## Limitations

- Analysis quality, latency, and context limits depend on the local model and device.
- A run consists of six sequential model requests; larger or slower models take longer.
- PDF output uses the browser's print dialog rather than a bundled PDF generator.
- FORKCAST does not verify claims against external sources. Treat model suggestions as decision support and check important facts yourself.
