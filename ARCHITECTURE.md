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

`POST /api/decisions` validates and saves an initial record before starting a background job. The orchestrator performs bounded external research through SearXNG when configured and available, then executes six sequential stages through non-streaming `POST /api/chat` calls to the selected Ollama model. A stage can contain multiple logical components, and each component can need a bounded retry or semantic repair. Each stage emits progress, validates the returned JSON shape and references, and saves the actual output. A failed or cancelled call keeps previously completed outputs.

Inference metrics are separate from the decision store. The backend serializes and coalesces versioned sidecar snapshots, replaces them atomically, and retains up to 32 runs. Provider measurements are collected at actual HTTP dispatch and response handling. Stage and component wall times are measured by the orchestrator. The existing single-server ownership of the data directory applies to both stores. On restart the telemetry store marks unfinished measurements interrupted without guessing an end time. The loopback performance endpoint reads retained metrics without changing decision records.

Validated logical components in Devil's Advocate, Revision, Simulator and Judge can be stored in a separate bounded checkpoint sidecar. An explicit retry revalidates any candidate against the exact prompt, relevant inputs and dependencies, schema, validation version, inference settings, and immutable Ollama digest. The backend does not use a mutable model tag as a substitute for the digest. A stage is still committed only after assembled validation. Committing the stage retires its checkpoints, while failed or interrupted stages can retain accepted components. Full reruns and decision deletion discard the decision's retired checkpoint data.

1. **Strategist** creates 2–4 options and an initial recommendation.
2. **Analyst** compares each option and lists risks, assumptions, and unknowns.
3. **Devil's Advocate** challenges the options and assumptions.
4. **Strategist Revision** revises every original option in light of the challenge.
5. **Simulator** explores optimistic, realistic, and pessimistic outcomes for each revised option. Scenario coverage carries no feasibility guarantee.
6. **Judge/Orchestrator** independently weighs the evidence and creates the final report.

The workflow passes bounded research context to agents as untrusted source material. Prompts require agents to distinguish supplied facts, external source claims, assumptions, and predictions. If research is unavailable, the report records that state rather than inventing sources.

## Research boundaries

- SearXNG is optional and defaults to `http://127.0.0.1:8080`.
- At most five search results are retained.
- Retrieved page content and response sizes are bounded; requests have timeouts.
- Public page retrieval checks literal addresses and every DNS answer. The socket receives the checked answers directly. Private and special-use addresses are rejected, and redirects are left unfollowed.
- Research status, retrieval time, source metadata, snippets, and retrieval status are persisted in the report.
- External source material is not independently verified. It is evidence for human review, not ground truth.

## Backend modules

- `backend/server.js`: Express routes, request limits, static production serving, and local startup.
- `backend/validation.js`: user input, settings, per-agent result checks, and saved assessment consistency.
- `backend/decision-measures.js`: structured measurement intake, bounded financial text extraction, and pure fixed-cost calculations.
- `backend/decision-integrity.js`: requirement evaluation, findings across stages, verified mitigation status, and recommendation readiness.
- `backend/ollama.js`: Ollama model discovery, connection test, bounded requests, cancellation, timeout, and JSON parsing.
- `backend/research.js`: SearXNG search, URL checks, bounded page retrieval, and graceful unavailable state.
- `backend/agents/definitions.js`: specialist role descriptions and shared prompt framing.
- `backend/orchestrator.js`: ordered execution, research handoff, output validation, persistence updates, cancellation, and SSE event replay.
- `backend/store.js`: validated JSON store, atomic replacement, recovery, and history operations.
- `backend/config.js`: defaults and project paths.

## Persistence model

The versioned store contains safe UI settings and decision records. A decision retains user inputs, research metadata, per-stage status and output, timestamps, terminal state, error information, and the final report. Updates write a temporary file in the store directory and rename it over the store. On startup, a previously running record is marked interrupted because its in-memory inference job cannot continue after process exit.

## Decision integrity

- Each measurement is scoped to a metric, unit, and optional month. Hard constraints and objectives use the same comparison engine with distinct consequences. Strategy estimates are checked against strategy-scoped requirements. Baseline-scoped requirements use supplied facts and are marked not applicable in individual strategy rows.
- The fixed-cash calculation uses supplied capital, matching-currency monthly fixed expenses, and the decision horizon. It computes fixed costs and capital remaining at the midpoint and end, plus the ending spending capacity if a minimum reserve is available. Its assumptions are zero revenue and zero additional expenditure. Missing values stay unknown.
- A model projection needs a specific supporting basis. Goal restatements, unsupported projections, and unreconciled numerical claims stay visible without counting toward compliance. A supported projection can equal the target. It remains a model estimate.
- Scenario contract 4 requires each revised strategy ID exactly once per scenario. ForkCast assembles coverage, isolates invalid fields and records evidence gaps. Repeated outcomes can be withheld. A missing outcome does not invalidate independent measurements. Disputed reserves cannot be restored by choosing a convenient ledger value. Structural and focused repairs are bounded.
- Judge narrative recovery isolates unsupported claims while retaining independent evidence. The application derives targets from recorded checks. Partial comparisons withhold the rating and make selection conditional. Insufficient evidence can prevent selection entirely.
- Devil’s Advocate may provide structured two-operand calculations. The integrity layer also checks a bounded set of arithmetic expressions from its narrative. Arithmetic verification checks the operation. Cash-flow assumptions require their own evidence.
- Challenge acceptance and verified mitigation use separate fields. Proposed mitigation remains open. The fixed-expense calculation can verify a rebuttal to a claim specifically attributed to fixed expenses alone. Other claims of completed mitigation remain unverified without independent evidence.
- When a strategy satisfies all recorded hard constraints, the Judge selects from that set. Otherwise, it can select a conditional path. Analyst rank stays independent of compliance. Direct Analyst score comparisons in the Judge’s alternative explanations are checked against the recorded scores. Violations, unmeasured hard constraints, evidence conflicts, and open challenges affect readiness. The preserved model rating is subjective.
- New decisions and full reruns use integrity version 7. The backend normalizes conservative requirement aliases and amount formats, retains original wording, reconciles cumulative cash receipts and movements against supplied opening cash and fixed expenses, and checks scenario evidence and period-specific Judge claims. Strategy-linked scenario evidence and authoritative action targets come from the same validated stage outputs. Historical reports and failed-stage retries retain their recorded analysis version.

## Frontend

The React client provides the command center, decision form, SSE-backed live workspace, data-derived fork map, final report, history, and settings. The workspace, map, final report, browser print layout, and Markdown export format the same assessment. Reports expose source links and research status when available. The browser never receives server environment variables.

Completed decisions also expose an exploratory decision intelligence workspace. The matrix uses the saved Analyst score, determinate structured objectives, and user-entered scores as separately labeled inputs. Scores with positive weight require complete values per strategy. Sensitivity varies one normalized weight and preserves the proportions of all other weights. Feasibility uses recorded hard checks and remains separate from preference. What-if calculations share the pure cash reconciliation and requirement comparison functions with the backend. Cumulative cash assumptions are scoped to a currency and month. Requirement dates stay explicit, and time-dependent values are not extrapolated.

Exploratory settings are keyed by decision, completed run and integrity version. They are sanitized and bounded in versioned browser storage, separate from the local JSON store. Original reports and exports contain recorded evidence only. Calculation views do not send exploratory inputs to the API or model.

The report and Markdown share the Judge recommendation, its supporting reasons and the summary of structured requirement checks. Earlier strategy descriptions and rationales are labeled as unverified historical evidence. Print uses full-width scenario sections with breaks between strategy rows. The presentation layer never writes to the saved decision.

## Observed release behavior

The saved V7 benchmark using local Ollama with `qwen3:4b` completed all six stages across retries. Six of nine strategy outcomes passed validation. Optimistic and pessimistic each had three validated outcomes. The realistic scenario had none. The recommendation remained conditional, both financial checks (cash reserve and monthly revenue) were unknown, and the evidence rating was withheld. This is one observed completion with evidence gaps. It establishes neither financial accuracy nor reliability across models.

Local release checks passed with 234 tests, zero failures and a successful production build. The npm audit reported zero known vulnerabilities at check time. Headless Chrome loaded the existing report at 1440 × 960 and 390 × 844 and produced an 11-page A4 PDF in memory. All nine comparison rows rendered without detected horizontal overflow. Print used three full-width stacked sections. No model was invoked during release verification.

## Trust boundaries and limitations

FORKCAST is designed for one local user and binds to `127.0.0.1`; it does not implement authentication or multi-user access control. Ollama URL and model are user-editable local settings, and credentials are disallowed in the URL. SearXNG queries may be forwarded to configured search providers. Inference results and retrieved external material are not guaranteed to be correct. Simulated scenarios are model-generated possibilities, not calibrated forecasts.

The API accepts loopback host headers and matching browser origins. Ollama and SearXNG may be deliberately configured on private networks and are contacted at their configured endpoints without following redirects. The local operating system protects the decision store and checkpoint contents from other processes with file access.
