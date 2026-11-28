# FORKCAST architecture

## Runtime

```text
React + Vite (browser)
        │ /api REST + Server-Sent Events
        ▼
Express API (loopback) ─────── Ollama local HTTP API
        │                            │
        ▼                            ▼
JSON persistence              selected local model
data/forkcast.json
```

The client uses Vite's development proxy in `npm run dev`. In production, Express serves `dist/` and the same `/api` endpoints. The default listener is loopback only.

## Decision lifecycle

`POST /api/decisions` validates and saves an initial record before starting a background job. The orchestrator sends six sequential non-streaming `POST /api/chat` requests. At each stage it marks the agent as thinking, emits a progress event, validates the returned JSON shape and strategy references, then saves and publishes the actual output. If a parsed response has a structural issue, the same agent gets one constrained repair attempt; malformed JSON or a second invalid result stops the run. The following stage receives the earlier outputs it needs. A failed or cancelled call keeps all previously completed outputs in the record. The final report comes from the Orchestrator's model response; it is not a static template.

1. Strategist creates 2–4 options and an initial recommendation.
2. Analyst compares each option and lists risks, assumptions, and unknowns.
3. Devil's Advocate challenges the options and assumptions.
4. Strategist revises the options in light of that challenge.
5. Simulator describes optimistic, realistic, and pessimistic scenarios.
6. Orchestrator independently weighs all outputs and creates the report.

Prompts instruct agents to treat user content as data, avoid invented external research, and distinguish facts from assumptions and predictions. Ollama JSON mode is requested, then output is parsed and checked against stage-specific validation. Invalid or malformed output fails the run with a recorded error instead of entering later stages.

## Backend modules

- `backend/server.js`: Express routes, request limits, static production serving, and local startup.
- `backend/validation.js`: User input, settings, and per-agent result checks.
- `backend/ollama.js`: Ollama model discovery, connection test, bounded requests, cancellation, timeout, and JSON parsing.
- `backend/agents/definitions.js`: Five role descriptions and shared prompt framing.
- `backend/orchestrator.js`: Ordered execution, output handoffs, persistence updates, cancellation, and SSE event replay.
- `backend/store.js`: Validated JSON store, atomic replacement, recovery, and history operations.
- `backend/config.js`: Defaults and project paths.

## Persistence model

The versioned store contains safe UI settings and decision records. A decision retains user inputs, per-stage status and output, timestamps, terminal state, error information, and the final report. Updates write a temporary file in the store directory and rename it over the store. On startup, a previously `running` record is changed to `interrupted` because its in-memory inference job cannot continue after process exit.

## Frontend

The React client provides the command center, decision form, SSE-backed live workspace, data-derived fork map, final report, history, and settings. The browser never receives server environment variables. The report's Markdown export is generated from the saved report; printing is delegated to the browser.

## Trust boundaries and limitations

FORKCAST is designed for one local user and binds to `127.0.0.1`; it does not implement authentication or multi-user access control. Ollama URL and model are user-editable local settings, and credentials are disallowed in the URL. Inference results are unverified model output. No Internet search or outside evidence source is used by the analysis pipeline.
