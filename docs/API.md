# FORKCAST REST API

The API is available under `/api`. During development, Vite proxies requests to Express on port `3001` and preserves the browser-facing Host header. The production server serves both the client and API. Requests use loopback host headers and, when supplied, matching browser origins. Request and response bodies are JSON unless a live event stream is specified. Request bodies are limited to 32 KB and use uncompressed JSON.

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
  "model": "qwen3:4b",
  "style": "balanced",
  "timeoutMs": 300000
}
```

The per-request Ollama timeout defaults to 300,000 ms and can be set in Settings or overridden for the server process with `OLLAMA_TIMEOUT_MS` (clamped to 10,000–600,000 ms). An explicit environment override takes precedence over the saved timeout when the store is opened. A timeout ends the request. Check that the configured Ollama service is responsive and the selected model is available, then use **Retry failed stage** to resume at the failed boundary.

## Decisions

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/decisions` | Validate a decision and begin asynchronous analysis; returns `202` with its ID. |
| `GET` | `/api/decisions?q=...&status=...` | Search up to 100 saved history summaries. |
| `GET` | `/api/decisions/:id` | Retrieve full inputs, stage outputs, and report. |
| `GET` | `/api/decisions/:id/performance` | Read retained local inference metrics for the decision, including earlier run attempts. |
| `POST` | `/api/decisions/:id/retry` | Explicitly resume a failed, cancelled, or restart-interrupted analysis at its first safe incomplete stage. |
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

The required fields are `title` (up to 120 characters) and `question` (up to 5,000). Context, objectives, constraints, and alternatives are optional. Supply up to 12 constraints and six alternatives, each up to 500 characters.

### Structured measurements

The optional `measures` object accepts up to 12 supplied `facts` and 12 `requirements`. The same shape is accepted for `POST /api/decisions/:id/rerun`.

```json
{
  "facts": [
    { "metric": "decision_horizon", "unit": "months", "value": 6 },
    { "metric": "starting_capital", "unit": "INR", "value": 1000000 },
    { "metric": "monthly_fixed_expenses", "unit": "INR", "value": 120000 }
  ],
  "requirements": [
    { "id": "cash_floor", "label": "Minimum ending reserve", "kind": "hard", "metric": "cash_reserve", "operator": ">=", "unit": "INR", "month": 6, "value": 200000 },
    { "id": "revenue_target", "label": "Monthly revenue target", "kind": "objective", "metric": "monthly_revenue", "operator": ">=", "unit": "INR", "month": 6, "value": 200000 }
  ]
}
```

Metric keys and requirement IDs are lowercase identifiers. Fact metric, unit, and month combinations and requirement IDs must be unique. `value` is a finite number. `month` is optional and, when present, is an integer from 1 to 600. Units are case-sensitive and are never converted. Requirements support `>=`, `>`, `<=`, `<`, and `=`. Optional `scope` defaults to `strategy`, which checks projected values. Use `baseline` to check a supplied fact. Matching requires the same metric, unit, and month. For financial data, an explicitly stated decision horizon can anchor an `ending cash reserve` value. Unspecified or conflicting data remains unknown.

The prose fields still work. The automatic extractor supports explicitly labeled startup capital, monthly fixed expenses, a horizon in months, minimum or maximum ending cash reserve, and a time-bound monthly revenue target written with an explicit currency. Plain-text constraints and objectives that cannot be evaluated are listed as unknown. Generic prose and ambiguous financial wording can be entered with `measures` for an exact check.

### Analysis integrity and report data

The six stages run in sequence through Strategist, Analyst, Devil’s Advocate, Revision, Simulator and Judge. ForkCast checks each output’s shape and references before saving or passing it on. Unresolved identity, coverage and structural failures stop the run. Simulator can finish with explicit evidence gaps under the version 7 contract below.

New completed reports include:

- `originalStrategies`, `revisedStrategies`, and `strategyTracking` with stable original-to-revised IDs.
- `comparativeScores`, calculated from the Analyst's scores and deterministically ranked by score.
- `analystScoreReview`, including the Judge's selected strategy, exact score, top score leaders, and any override reason.
- `challengeResolutions`, with the disposition, rationale and any model-reported mitigation status or evidence for each challenge.
- `agentDisagreements`, documenting earlier agent recommendations that differ from the Judge's selection.
- `scenarioAnalysis`, containing optimistic, realistic, and pessimistic outcomes for every revised strategy on version 4 and 5 runs. `viableStrategyIds` is retained for compatibility and identifies scenario coverage.

Version 4 decision records include a server-generated `assessment` alongside `stages` and `report`. The assessment includes supplied facts, measurable and unmeasured requirements, the computed fixed-cash baseline when applicable, baseline and strategy checks, scenario reconciliations, findings, challenge mitigation status, and outstanding unknowns. Individual checks use `satisfied`, `violated`, `unknown`, or `not_applicable`. A satisfied strategy check means its recorded value meets the threshold at the matching unit and month. `noFullyCompliant` is true when there are hard constraints and no strategy has satisfied all of them. `recommendation.status` is `ready` or `conditional`, with blockers listed separately. The historical Judge `confidence.score` remains a subjective evidence rating.

Version 5 adds `assessment.version`, `assessment.calculations`, and evidence labels on strategy and scenario estimates. A goal or limit used as a projection basis is labeled `source: "target"`. Only supported, comparable measurements count toward a check. Scenario claims that remain unstructured or conflict after one targeted repair are retained as findings, with affected checks marked unknown. Each strategy outcome includes assumptions and early warnings, which can explicitly record unknowns. The Devil’s Advocate stage accepts optional `calculations` entries with `operation` (`add`, `subtract`, `multiply`, or `divide`), two ordered numeric `operands`, a claimed `result`, and optional `unit`. The assessment shows the computed result and arithmetic status separately from the model's claim. Checking the operation does not verify the operands as observed facts.

Records with `integrityVersion: 6` retain version 5 assessment semantics. The Judge stage and report carry the same server-derived `requirementTargets` array. Each entry records the requirement ID, kind, metric, comparison operator, unit, target, optional measurement month, evidence basis, and check status. An assessed value and its distance from the target are present when comparable evidence is available. Strategy requirements use the realistic scenario when present, including unknown results, and otherwise use the revised strategy checks. Baseline requirements use the supplied baseline. An action may reference an applicable `requirementId`; its `timeframe` describes when to do the work. Generated early warnings remain scenario signals.

Judge selection leaves `analystScoreReview.overrideReason` empty for any Analyst top scorer. An actual override requires a substantive explanation. Supported narrative checks guard against common compliance claims, while numerical target data is rendered from deterministic checks. For a measured plan, ForkCast first retains individually validated actions. A component that cannot be safely isolated can receive one semantic repair. When measured requirements exist and the plan still needs a requirement-linked action, the application adds a deterministic verification step marked with `source: "requirement_check"`. Historical reports and failed-stage retries retain their recorded integrity version.

New decisions and full reruns now use integrity version 7. For a cash reserve check in a new run, the backend reconciles cash through the specified currency and month. Cash flow rows may include cumulative receipts, additional expenses, funding, debt proceeds, debt repayments, and separately recorded recognized revenue. Starting capital and monthly fixed expenses use supplied facts. Matching structured facts can supply cash movements via `cash_receipts`, `additional_expenses`, `funding_received`, `debt_proceeds`, `debt_repayments`, and `recognized_revenue`. Omitted amounts remain unknown. A conflicting or unsupported reserve remains visible without counting as satisfied. Models may supply explicit cash-flow assumptions, which remain projections after reconciliation.

Version 7 normalizes explicit currency amounts, including INR lakh and crore, Indian or Western comma grouping, known cash and revenue aliases, explicit comparison operators, and unambiguous month wording. For example, a supplied month-six INR 200,000 minimum and a text constraint `Minimum ending cash reserve: ₹2 lakh` match when the six-month decision horizon is known. Equivalent wording is retained in `originalWording`. Distinct amounts, currencies, periods, operators, and scopes stay separate. Ambiguous or unrecognized clauses remain visible as unmeasured requirements.

A lone inadequate Simulator overview receives one outcome-only repair. Version 7 uses the same strategy-ID-based repair for single and multiple affected rows. An unusable overview alongside row errors can be omitted. A foreign financial basis makes the affected row unavailable. Ambiguous identity or structure and isolated measurements requiring fresh financial reconciliation can trigger one full-response correction. Every assembled scenario must pass coverage, attribution, measurement and consistency checks.

With `scenarioValidationVersion: 3`, every revised ID still occurs once per scenario. A validated row has an outcome, assumptions, consequences, early warnings and risks. An unavailable row contains only `{ "strategyId": "…", "evidenceStatus": "unavailable" }`. An unavailable overview contains only `type`, `evidenceStatus: "unavailable"` and `strategyOutcomes`. Only ForkCast can create these markers. Missing rows have no estimates or ledger and their strategy checks are unknown. A shared activity needs a concrete relationship. Unchanged comparable projections need an explanation linked to an assumption.

The completed decision keeps `status: "completed"`. Partial results include `assessment.scenarioGaps` with the scenario type and, for a row, its strategy ID. List responses include `partialEvidence: true` for affected decisions. Each gap makes the recommendation conditional. ForkCast derives the partial summary and reasons from validated coverage and Analyst ranking. Judge and report use `confidence.level: "unavailable"`, a rationale and no score. Complete reports retain their numeric rating. The same markers appear in stage events, the final report and stored decisions. Historical reports retain their original schema and wording.

The workspace, map, report, and both export formats use the same assessment. Older saved decisions remain readable and fields unavailable in a legacy record are shown as unrecorded.

The interactive decision intelligence workspace reads completed decision records from the existing endpoints. Exploratory weights, scores and hypothetical assumptions are stored in the current browser by completed run. They are not sent to this API, included in the original report exports, or written to decision or checkpoint files. This client feature requires no API or integrity version change.

## Local performance summaries

`GET /api/decisions/:id/performance` returns `{ "runs": [...] }` in attempt order. An existing decision without retained telemetry returns an empty array. A missing decision returns `404`. The endpoint does not rerun analysis or reconstruct metrics for older decisions.

Component checkpoints can be reused on explicit retry, including after restart. The backend checks the retained decision lineage, inputs, upstream outputs, rendered prompt, schema, validation version, inference configuration, research evidence, and immutable model digest. An unavailable digest prevents reuse. Committed stages retire their checkpoints. Full reruns start a fresh lineage. Checkpoint hits do not dispatch inference. `avoidedProviderRequestsLowerBound` counts one initial request per hit, since additional avoided retries are unknown. Summaries separately count misses, invalidations, and unavailable checkpoints.

- Each run has `decisionId`, `runId`, `runNumber`, start and end timestamps, terminal status, failure category, and `durationMs`. Stages and logical components have their own boundaries. Run wall time includes research, stage work, and saving the result or failure. A resumed run includes only work in that attempt.
- `logicalComponentCount` counts component executions. A component can dispatch multiple provider requests because of a transport or format retry and a separate semantic repair. `providerRequestCount` counts actual client dispatches to Ollama, including dispatches that later fail. `providerRetryCount` counts extra attempts within one provider call. `semanticRepairCount` counts components for which a semantic repair was initiated. The component records its repair type and outcome. A failed repair followed by an accepted deterministic fallback is labeled `fallback-used`.
- Simulator `strategy-rows` repairs expose `strategyRecovery` counts for affected strategies, focused dispatches and checkpoint results. `repairOutcome: "partial"` means some scenario evidence was withheld. `validationIssues` and `validationFields` contain bounded categories and schema paths per phase. Older runs may omit them.
- Provider rows include the requested model tag when safe to record, timestamps, request wall time, stop reason, prompt and generated tokens, prompt evaluation, generation, and model loading time when Ollama supplies them. Provider durations are converted from nanoseconds to milliseconds. Prompt-size estimates from console diagnostics are excluded. `accumulatedRequestMs`, `promptTokens`, and `generatedTokens` each report a `total` and `measuredRequests` count. Missing measurements are `null`, and a partial total covers only the measured requests. Run wall time, stage durations, component durations, and request wall time are nested measurements. Adding them together would double-count time.
- `failedLocation` identifies the terminal stage and component when one was active. `slowestComponents` lists up to five components with measured durations. On restart, a retained open run is marked interrupted at an observed restart time. The time and duration at the interruption remain unknown.
- The backend keeps up to 32 recent runs in a versioned local sidecar alongside the decision store. It retains active runs when making room for a new run. Each run has space for 64 components and four requests per component, or up to 14 dispatches for a complete scenario with six focused calls and provider retries. A run that hits a component or request cap is marked `limited`. The sidecar contains bounded identifiers, statuses, and measurements. It excludes prompts, responses, error messages, research content, credentials and host URLs. Malformed or unreadable telemetry does not affect decision history or the analysis workflow.

## Live event format

The SSE endpoint sends default `message` events with an incrementing event ID. The JSON `type` is `started`, `stage`, `completed`, `failed`, or `cancelled`. A stage event includes `stage`, `status`, `label`, and, on completion, the validated actual `output` and the updated `assessment` for runs using integrity version 4 or later.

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

### Simulator evidence contract 4 (integrity version 7)

New Simulator completions set `scenarioValidationVersion: 4`. ForkCast builds each overview from the count of available outcomes for the required IDs. Overview lists are empty. Strategy rows can include `evidenceGaps` with affected field names, `repeated-outcome` for insufficient differentiation, `measurement` for rejected estimates and `cash` for quarantined reserve evidence. An outcome may be absent only with an outcome gap. Other validated fields remain usable. An explicit unknown supplies no factual support. Use the scenario-specific assessment checks for feasibility.

The assessment's `scenarioGaps` entries include type, strategyId and fields. Gaps withhold the rating and make a selection conditional. If no strategy has an available scenario outcome or a supported scenario estimate, ForkCast completes the Judge stage deterministically. The assessment recommendation has status `insufficient`, the Judge and report omit recommendedStrategyId and analystScoreReview, and confidence has level unavailable with no score. History marks partial evidence. Consumers must not substitute a previous agent's preferred ID. Earlier completions keep their recorded evidence and wording.

### V7 Judge narrative recovery

New Judge runs isolate recognized financial claims, unsupported risk schedules and compliance assertions from schema-valid narrative fields. Missing text is identified inline as unavailable after validation. An unavailable risk description has unspecified severity. An empty risk register stays empty with a Judge stage note. A gap supplies no financial evidence. The selected strategy's requirement summary is derived from validated requirementTargets, including unknown statuses. Scenario gaps still withhold the rating and insufficient evidence still prevents selection.

Telemetry can report repairType `judge-fields` with repairOutcome `partial` for local field isolation. A prior structural retry retains the full-response route. This needs no new decision schema or migration. Selection, identity, coverage, schedule, ranking and final integrity checks remain mandatory.
