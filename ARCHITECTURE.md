# FORKCAST architecture

## Runtime

```text
React + Vite (browser)
        │ /api REST + Server-Sent Events
        ▼
Express API (loopback) ───── Ollama local HTTP API
        │
        ├──── SearXNG JSON search (optional)
        │          │
        │          └──── bounded retrieval of selected public pages
        ▼
JSON persistence
data/forkcast.json
```

The client uses Vite's development proxy in `npm run dev`. In production, Express serves `dist/` and the same `/api` endpoints. The default listener is loopback only.

## Decision lifecycle

`POST /api/decisions` validates and saves an initial record before starting a background job. The orchestrator performs bounded external research through SearXNG when configured and available, then sends six sequential non-streaming `POST /api/chat` requests to the selected Ollama model. Each stage emits progress, validates the returned JSON shape and references, and saves the actual output. If a parsed response has a structural issue, the same agent gets one constrained repair attempt; unresolved invalid output stops the run. A failed or cancelled call keeps previously completed outputs.

1. **Strategist** creates 2–4 options and an initial recommendation.
2. **Analyst** compares each option and lists risks, assumptions, and unknowns.
3. **Devil's Advocate** challenges the options and assumptions.
4. **Strategist Revision** revises every original option in light of the challenge.
5. **Simulator** classifies viable options and describes optimistic, realistic, and pessimistic outcomes for each viable option.
6. **Judge/Orchestrator** independently weighs the evidence and creates the final report.

The workflow passes bounded research context to agents as untrusted source material. Prompts require agents to distinguish supplied facts, external source claims, assumptions, and predictions. If research is unavailable, the report records that state rather than inventing sources.

## Research boundaries

- SearXNG is optional and defaults to `http://127.0.0.1:8080`.
- At most five search results are retained.
- Retrieved page content and response sizes are bounded; requests have timeouts.
- Redirects are not followed and private, loopback, link-local, and local host targets are rejected.
- Research status, retrieval time, source metadata, snippets, and retrieval status are persisted in the report.
- External source material is not independently verified. It is evidence for human review, not ground truth.

## Backend modules

- `backend/server.js`: Express routes, request limits, static production serving, and local startup.
- `backend/validation.js`: user input, settings, and per-agent result checks.
- `backend/ollama.js`: Ollama model discovery, connection test, bounded requests, cancellation, timeout, and JSON parsing.
- `backend/research.js`: SearXNG search, URL checks, bounded page retrieval, and graceful unavailable state.
- `backend/agents/definitions.js`: specialist role descriptions and shared prompt framing.
- `backend/orchestrator.js`: ordered execution, research handoff, output validation, persistence updates, cancellation, and SSE event replay.
- `backend/store.js`: validated JSON store, atomic replacement, recovery, and history operations.
- `backend/config.js`: defaults and project paths.

## Persistence model

The versioned store contains safe UI settings and decision records. A decision retains user inputs, research metadata, per-stage status and output, timestamps, terminal state, error information, and the final report. Updates write a temporary file in the store directory and rename it over the store. On startup, a previously running record is marked interrupted because its in-memory inference job cannot continue after process exit.

## Frontend

The React client provides the command center, decision form, SSE-backed live workspace, data-derived fork map, final report, history, and settings. Reports expose source links and research status when available. The browser never receives server environment variables.

## Trust boundaries and limitations

FORKCAST is designed for one local user and binds to `127.0.0.1`; it does not implement authentication or multi-user access control. Ollama URL and model are user-editable local settings, and credentials are disallowed in the URL. SearXNG queries may be forwarded to configured search providers. Inference results and retrieved external material are not guaranteed to be correct. Simulated scenarios are model-generated possibilities, not calibrated forecasts.
