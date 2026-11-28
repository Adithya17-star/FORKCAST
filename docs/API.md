# FORKCAST REST API

The API is available under `/api`. During development, Vite proxies requests to Express on port `3001`; the production server serves both the client and API. Request and response bodies are JSON unless a live event stream is specified. Request bodies are limited to 32 KB.

## Health and configuration

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | API liveness. |
| `GET` | `/api/settings` | Allowlisted Ollama URL, model, reasoning style, and timeout. No environment or secret values. |
| `PUT` | `/api/settings` | Update `ollamaBaseUrl`, `model`, `style` (`concise`, `balanced`, `thorough`), and/or `timeoutMs` (10,000–600,000). |
| `GET` | `/api/ollama/status` | Connection, selected-model availability, and discovered local model names. |
| `GET` | `/api/ollama/models` | Installed local models, or `503` if Ollama cannot be reached. |
| `POST` | `/api/ollama/test` | Check Ollama, selected model availability, and a short real model response. |

Example settings update:

```json
{
  "ollamaBaseUrl": "http://127.0.0.1:11434",
  "model": "qwen2.5:3b",
  "style": "balanced",
  "timeoutMs": 300000
}
```

The per-request Ollama timeout defaults to 300,000 ms and can be set in Settings or overridden for the server process with `OLLAMA_TIMEOUT_MS` (clamped to 10,000–600,000 ms). An explicit environment override takes precedence over the saved timeout when the store is opened.

## Decisions

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/decisions` | Validate a decision and begin asynchronous analysis; returns `202` with its ID. |
| `GET` | `/api/decisions?q=...&status=...` | Search up to 100 saved history summaries. |
| `GET` | `/api/decisions/:id` | Retrieve full inputs, stage outputs, and report. |
| `GET` | `/api/decisions/:id/events` | Subscribe to the live job using Server-Sent Events. Replays events on connection. |
| `POST` | `/api/decisions/:id/cancel` | Cancel an active job. |
| `DELETE` | `/api/decisions/:id` | Delete a non-running saved decision. |

Decision request:

```json
{
  "title": "Career move",
  "question": "Should I leave my stable job for an early-stage startup?",
  "context": "I have six months of savings.",
  "objectives": "Learn while keeping a manageable downside.",
  "constraints": ["I need to decide by June"],
  "alternatives": ["Stay", "Join now", "Negotiate a later start"]
}
```

The required fields are `title` (up to 120 characters) and `question` (up to 5,000). Context, objectives, constraints, and alternatives are optional. List fields accept up to 12 strings of at most 500 characters.

### Analysis integrity and report data

The existing six-stage workflow remains serial: Strategist, Analyst, Devil's Advocate, Strategist revision, Simulator, and Orchestrator/Judge. Before an output is saved or passed to the next stage, FORKCAST validates both its shape and its references to earlier stages. A structurally valid response can still fail validation if it drops an original strategy, omits an Analyst score, references an unknown challenge, contradicts the Analyst ranking, or leaves a strategy without scenario outcomes. One constrained repair attempt is made; unresolved issues fail the run with a human-readable validation error.

New completed reports include:

- `originalStrategies`, `revisedStrategies`, and `strategyTracking` with stable original-to-revised IDs.
- `comparativeScores`, calculated from the Analyst's scores and deterministically ranked by score.
- `analystScoreReview`, including the Judge's selected strategy, exact score, top score leaders, and any override reason.
- `challengeResolutions`, with each Devil's Advocate challenge marked accepted or rejected and its rationale.
- `agentDisagreements`, documenting earlier agent recommendations that differ from the Judge's selection.
- `scenarioAnalysis`, containing optimistic, realistic, and pessimistic outcomes for each viable strategy, plus explicit exclusion reasons.

The report and decision fork map read from this same completed report data. Older saved decisions remain readable and are not migrated; fields unavailable in a legacy record are shown as unrecorded.

## Live event format

The SSE endpoint sends default `message` events with an incrementing event ID. The JSON `type` is `started`, `stage`, `completed`, `failed`, or `cancelled`. A stage event includes `stage`, `status`, `label`, and, on completion, the validated actual `output`.

While an agent response is being recovered, a `stage` event may include `retryAttempt` and a safe `retryReason` code. It never includes the raw model response or prompt.

```json
{
  "id": 2,
  "type": "stage",
  "stage": "analyst",
  "status": "thinking",
  "label": "Analyst compares options"
}
```

## Errors

Validation errors return `400` with `{ "error": "..." }`. Missing records return `404`. Conflicting cancellation/deletion requests return `409`. Ollama unavailability, timeout, model errors, malformed JSON, and schema failures are stored on the run and emitted as a terminal event with a human-readable `error`. Malformed, empty, truncated, or non-object responses get one constrained format retry. A parsed but structurally or cross-stage invalid response gets one separate validation repair attempt. Cancellation is never retried. An unresolved output fails the run with a human-readable error; no placeholder output is substituted.
