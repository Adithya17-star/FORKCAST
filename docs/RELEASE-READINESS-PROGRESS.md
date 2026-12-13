# Release readiness implementation record

Baseline: `forkcast-v2` at `50ad631`. The working tree was clean, and the original local store, sidecars, and benchmark backups were fingerprinted. Verification uses local mocks and isolated copies.

| Milestone | State |
| --- | --- |
| A. Scenario activity matching | Verified with 4 scenario consistency tests. |
| B. Outcome validation and repair | Targeted scenario, telemetry, and orchestrator suite passed 95 tests. |
| C. Strategy validation and compatibility | Reserved metadata IDs fail live validation. The isolated historical store opened before and after recovery without quarantine. |
| D. Measurement guidance and integrity presentation | Targeted tests verified currency suggestions, grouping, strategy provenance, and Markdown rendering. |
| E. Inference prompt optimization | Matched offline replay completed both versions in 20 mock requests with identical assessments. Analyst input changed from 4,891 to 4,517 characters and Revision from 29,010 to 23,484. |
| F. Defensive security review | Local API, endpoint and DNS policy, report, and lockfile checks completed. npm audit found zero known vulnerabilities. |
| G. Recovery and final verification | Complete. Both full suites passed 207 tests. The production build, Git whitespace checks, isolated retry, and original file checksum comparison passed. |

The V7 copy retained all three stored decisions and the four completed upstream stages. The first mocked Retry began at Simulator and invalidated the original classification checkpoint under a different mock model digest. An injected timeout left a new classification checkpoint. After reopening the copy, Retry hit that checkpoint with zero classification requests, repaired the optimistic strategy outcome, and completed Simulator and Judge. The finished copy reopened without quarantine. The original benchmark remains failed.

The prior form text incorrectly claimed that no web research occurs. Markdown included the stored research note but omitted source details. The form and exported report now describe the applicable research state. The public page connector resolves and checks all DNS answers and supplies the checked addresses to its socket. Configured Ollama and SearXNG endpoints can intentionally use private addresses and reject redirects. ForkCast still relies on operating-system permissions against other local processes, and a configured search service receives the decision title and question. Checkpoint contents may contain local decision evidence. Browser-generated PDF and live inference performance were outside this verification.

The final production assets were 356.05 kB JavaScript (108.53 kB gzip) and 54.30 kB CSS (13.03 kB gzip). The overridden run used Ollama timeout, URL and model, SearXNG URL, data directory and port overrides. The process values were restored. All 16 original workspace data and external benchmark files matched their captured SHA-256 hashes. The package dry-run listed 75 entries and excluded private data, environment files, and logs.

For current verification, use the isolated Simulator command at the end of this record.

## Adaptive Simulator recovery

V7 Run 4 resumed at Simulator and reused classification in 21.76 ms without a provider request. The optimistic initial request took 241.14 seconds and the full-response repair took 203.90 seconds. Both returned normally. Both failed semantic checks, and the terminal diagnostics identified three inadequate strategy outcomes and two reserve target restatements. The previous field-repair route needed one strategy ID and excluded projection edits, so it routed this failure to full regeneration. The exact rejected responses were unavailable.

Simulator still tries a complete scenario first. For a structurally valid scenario with issues isolated to multiple strategy rows, it uses validated IDs to keep intact rows and fields. It deterministically drops unsupported or conflicting projections and retains consistent estimates. It requests a qualitative patch only for fields still requiring repair, with at most one focused call per affected row and at most six such calls. The provider's existing single retry can make the total up to 14 dispatches including the initial request. Requirements stay separate from estimates and cash reconciliation. Focused patches cannot introduce projections or structured cash movements. Rows whose issues are resolved by pruning need no request. The assembled scenario still goes through coverage, measurement, activity, prior-scenario and comparison validation. For cases like invalid coverage or scenario-wide errors, the existing bounded repair routes remain available. An exhausted adaptive route fails rather than generating a second full scenario.

Accepted focused patches may be reused only with matching initial scenario evidence, upstream and earlier scenario evidence, model digest, settings, prompt, schema and validation contract. Provisional comparisons without matching evidence are ineligible for a row checkpoint. Failed final assembly discards the patches involved. Telemetry records the route, affected strategy count, provider request count, checkpoint results, issue categories and outcome. It stores no rejected response bodies. Scenario checkpoint validation version 2 invalidates old scenario entries while keeping compatible classification entries reusable. Existing reports and failed records open without migration.

In the sanitized optimistic scenario tests, clean generation used one 4,958-character prompt. Repairing three inadequate outcomes plus two reserve target restatements took four requests, with focused prompts of 2,651–2,997 characters. Two affected rows took three requests. Target restatements alone needed no additional requests. Failure in the first focused row stopped after two total requests. Failing the final comparison after two locally usable repairs took three total requests. These are character counts from mock requests including the research wrapper. They provide no new measurements of local model latency or token counts.

On temporary copies of the three original V7 data files, an injected second-row failure left one accepted patch. Mock retry after reopening hit that patch and the compatible mock classification checkpoint, then completed Simulator and Judge in 12 total mock requests. The four upstream stage records matched exactly and all three decision records remained readable. The optimistic scenario used one 7,685-character initial prompt and two focused prompts of 3,092 and 2,922 characters on that retry. The mock model digest differed from the original, so the first run invalidated the original classification entry. The original decision, telemetry and checkpoint files were untouched. Live recovery quality and latency remain unverified.

Verification passed with 219 tests, a production build and `git diff --check`. The SHA-256 hashes of all three original data files matched their pre-change values.

## Inference reliability correction after Run 5

The baseline was `forkcast-v2` at `ed443ac`. Decision `bc31e9b2-6370-414c-862d-5df3bffc9533` failed in Run 5, `6002d267-894a-4a88-8a91-f1fd772d3c65`. Both original responses are unavailable. The local store retains the terminal error and the telemetry retains categories, counts and timing.

### Confirmed behavior and remaining hypotheses

| Step | Duration | Prompt / generated tokens | Result |
| --- | ---: | ---: | --- |
| Classification | 32.20 ms | 0 requests | Compatible checkpoint hit |
| Optimistic generation | 176.47 s | 1,701 / 1,018 | Provider stopped normally. Validation found outcome detail and foreign activity issues. |
| Full-response repair | 111.78 s | 1,947 / 734 | Provider stopped normally. The outcome in row index 2 still failed. |

The run took 288.39 seconds. At the baseline, `backend/orchestrator.js:1598–1604` chose a single overview patch, a single-row patch, a multi-row plan or full regeneration. `backend/scenario-consistency.js:158–191` required every issue to map to a supported row field for either row path. A bad overview alongside a row error had no common route. A foreign activity in a projection or cash-flow basis also fell through. A single row with an inadequate outcome and an unrelated risk was already patchable. Mixed categories alone do not identify which path was blocked. The initial paths and the live process revision were not recorded. The terminal array index cannot identify a strategy or establish whether its prose was meaningful.

At `backend/validation.js` the outcome check relied on a finite English event vocabulary. Offline probes reproduced false rejections for short changes such as “Orders rebound.” and “Pilots convert.” The old example “Pilot delays push back renewals.” passes because the noun “delays” matches a change verb. A token match alone cannot establish the intended meaning. The schema constrained type and length, while additional checks enforced change, attribution and comparison evidence. These are heuristic checks. The old prompt combined overview, row narratives, activities, optional estimates, cash movements and prior-scenario reconciliation. That many simultaneous obligations may burden a small model, but the retained evidence cannot establish causality.

`backend/ollama.js:318–327` requests `think: false` and a bounded `num_predict`. The two reported token sums were 2,719 and 2,681 against a reported 4,096-token context. Neither stop reason was `length`. No timeout, format retry or output-limit stop was recorded. The client inherits the provider context length. The counts cannot establish the original pre-truncation length, actual retained instructions or hidden thinking. The Judge was still waiting. Its selection, alternatives, risk, schedule, action and disagreement checks can independently exhaust a correction, and its prompts can also grow with evidence. Run 5 supplies no Judge timing or failure evidence.

### Architecture and implementation

Always generating one strategy at a time would increase calls for every successful scenario. A second full regeneration would repeat the expensive path seen in Runs 4 and 5. Accepting weak prose would obscure the evidence gap. ForkCast retains the one-request success path, simplifies the initial instructions, and replaces the two row routes with one ID-checked plan. The provider still returns a complete scenario. The application alone can create an unavailable marker.

- `backend/orchestrator.js` and `backend/scenario-consistency.js` handle one to six affected IDs. Missing, empty and placeholder outcome strings receive targeted diagnostics when identity and structure are safe. Each affected row gets at most one qualitative repair. A mixed invalid overview can be withheld independently. A foreign financial basis makes its row unavailable because rewording the basis would create attribution. Unsupported targets can be removed deterministically. An isolated mismatch requiring financial reconciliation can still receive one full correction. Existing unresolved measurement findings remain unverified. There is no recursive semantic retry.
- `backend/agents/schemas.js` and `backend/validation.js` require an unavailable strategy row to contain only its ID and status. A missing overview retains the type, status and the linked rows. An exhausted narrative is withheld only after validated coverage. Full assembly checks coverage, shared activities, prior scenarios, ranking claims and measurements again. Invalid IDs, malformed structure, unsafe numerical repairs, failed comparisons and provider errors can still stop the run. Cancellation remains a cancellation.
- `backend/decision-integrity.js` creates `assessment.scenarioGaps`. Missing rows contribute no estimates, cash movements, requirement satisfaction or objective credit. Their checks stay unknown even if Revision supplied a matching estimate. Any gap makes the comparison conditional. Judge still selects a strategy and evaluates alternatives, risks, actions and disagreements. ForkCast withholds incomplete comparisons from Judge evidence and derives the partial summary and reasons from coverage and Analyst ranking. It skips the summary and confidence requests, emits an unavailable rating without a numeric score, and validates those fields again at persistence.
- The workspace, history, comparison, fork map, report, Markdown and print view distinguish partial evidence. The workflow still ends as `completed` when a valid partial report exists. The API contract is in [API.md](API.md). Scenario validation version 3 invalidates older scenario and patch checkpoints. Classification keeps its independent compatibility key. Partial scenarios are ineligible for reuse as complete evidence. A valid patch still needs the same original response fingerprint, model, schema, prompt, configuration and upstream evidence. No migration rewrites old records.
- `backend/inference-telemetry.js` records `partial`, bounded field paths and issue categories without raw prose. Up to six focused calls plus the initial request can each incur the provider's existing single retry. Shorter requests can increase total prompt processing when several rows need repair.

### Verification and release blockers

The complete `npm test` run passed 228 tests in 18.15 seconds with zero failures, skips or cancellations. The production build passed in 1.95 seconds of Vite build time. `git diff --check` and `node --check scripts/smoke-simulator.js` passed. Real Ollama inference and browser print output were outside this verification.

The original decision stayed failed at Simulator with Judge waiting and the four upstream stages completed. All three original SHA-256 values matched before and after verification.

| File | SHA-256 |
| --- | --- |
| `data/forkcast.json` | `972DD167F58F3E38968BE6E602B954DB221D6664D13ABDA4F175514F9408FD63` |
| `data/inference-telemetry.json` | `FB01C32F3ECE3C852FC7FEBB036B6AC92FA787FA8ACF2DE77F30278195D4F1FF` |
| `data/component-checkpoints.json` | `B13534E77D3D1E7C89B925B47A013062CC0AC7D05AC9C1F691044A6C9895D17D` |

Sanitized tests cover mixed overview and row failures, foreign financial bases, one and multiple invalid outcomes, short events, placeholders, valid sibling retention, missing or unsupported estimates, rejected numerical repairs and cross-row comparisons. They also cover missing realistic evidence despite a satisfied Revision check, conditional Judge output, withheld confidence, export text, tamper rejection, historical version 2 wording, interruption, checkpoint compatibility and the isolated diagnostic.

In the three-strategy mock, the optimistic prompt fell from 4,958 to 3,966 characters. Three row repairs used 2,378, 2,145 and 2,491 characters. The clean path took one request and the repaired path four. These are measured characters including the research wrapper. They cannot predict token savings or CPU latency.

Two offline exercises used separate copies of the V7 store and sidecars, synthetic failures matching the two categories and a different mock model digest. An injected second-row interruption tested restart. Both retries hit the compatible mock classification checkpoint. The first reused an accepted patch and finished with a scored report. The second withheld a rejected row, made no reuse claim for it and finished with a conditional report without a rating. All three decisions reopened. The four completed upstream stage records matched exactly. The smoke command itself was tested with injected providers for validated, partial and failed outcomes.

### Isolated real-model verification after review

With the existing local Ollama service running at `http://127.0.0.1:11434`, open PowerShell in the repository root and run the following command once.

```powershell
node .\scripts\smoke-simulator.js
```

The command pins `qwen3:4b`, model ID prefix `359d7dd4bcda`, Balanced and 450 seconds per request. It validates the failed V7 decision and reads its four saved stages. It uses a private temporary directory, disables research, and copies only the classification checkpoint into isolated memory for compatibility checking. A miss regenerates classification. The optimistic component always runs through the application path. It stops before realistic, pessimistic and Judge. It never opens the decision store for writing. The temporary checkpoint and telemetry files are removed on normal exit or cooperative cancellation.

Read the final JSON for measured dispatch counts, per-request duration, provider token counts and stops, validation paths, categories, route, missing rows and check statuses. Exit 0 means the optimistic component validated, exit 2 identifies partial evidence or an unverified measurement fallback, and exit 1 indicates failure. A validated scenario can still have unknown or violated requirements. A partial result requires review of the missing evidence.

Live inference was deliberately deferred. Release readiness still requires the real optimistic smoke result and a separate authorized end-to-end local run, including Judge, report usefulness, any evidence gaps and actual CPU time. Small-model language coverage, context headroom on longer inputs and the rate of partial results remain uncertain.

## Master 3E — deterministic Simulator assembly

Run 6 reached the full-response branch because mixed recovery required every non-row diagnostic to be a narrative error on output.outcome. The measurement diagnostic on output.consequences defeated that guard. The remaining mixed diagnostics after regeneration met neither fallback. The original rejected bodies were not retained.

For new V7 scenarios the provider supplies type and strategyOutcomes. ForkCast checks identity and exact coverage, discards redundant overview prose, and counts available row outcomes. Field gaps preserve unrelated evidence. Conflicting values, unsupported estimates and unexplained repeats cannot establish compliance. A disputed reserve suppresses cash reconstruction for that row. Each affected strategy can receive one focused qualitative patch. Repeated outcomes are withheld without requesting artificial differences. Ambiguous structures get one complete retry with no further model repairs. Invalid identity, malformed structure or unresolved final consistency errors fail closed. Transport failures remain failures.

Scenario validation version 4 participates in scenario and focused patch fingerprints. The classification contract remains unchanged. Complete scenario hits require revalidation. Partial scenarios are persisted with the completed stage, not reused as complete component hits. Earlier reports stay on their saved contract. The API section on contract 4 describes conditional reports and abstention.

Sanitized Run 6 regression uses shuffled IDs, a repeated overview and three repeated outcomes, foreign assumptions, two conflicting projection sets, unrelated supported estimates and an unsupported overview amount. It requires one initial pessimistic call and one focused assumptions patch, with no full regeneration. Automated smoke coverage uses a mock provider. No live inference was authorized.

### Isolated verification after approval

Run from the repository root in PowerShell with the local model available.

```powershell
node .\scripts\smoke-simulator.js pessimistic
node .\scripts\smoke-simulator.js all
```

Single modes optimistic (default), realistic and pessimistic omit earlier scenarios. Only all exercises ordered cross-scenario comparisons and final assembly. Each run validates the failed V7 record and four saved upstream stages, copies only the compatible classification candidate, and uses temporary telemetry and checkpoints. Judge and live retry are excluded. Inspect JSON for dispatched requests, durations, token counts, routes, gaps and requirement statuses by type and strategy. Exit codes are 0 validated, 2 partial and 1 failed. Unknown or violated checks can coexist with structurally validated results. Model performance and usefulness remain unverified.

Automated verification passed with 230 tests, zero failures and a Vite production build of 45 modules. Live inference remains pending approval.

## Master 3F — Judge narrative recovery

Run 7 stopped in Judge risks after 252.13 seconds. Both the initial and semantic repair requests hit a length stop once and completed on provider retry. The terminal error identifies the requirement prose guard. The initial validation reason and rejected text were not retained. A component-wide issue previously triggered full regeneration and the risks component had no isolation fallback.

New V7 runs validate structure first, isolate unsafe sentences or fields and recheck the complete component before checkpointing. This covers risks and mitigations, summary, recommendation, confidence explanation, reasons, alternatives, assumptions, uncertainties and disagreements. Valid measured actions can be retained before regeneration. A real ranking override still needs valid reasoning. The application reports missing evidence explicitly and derives the requirement summary from the existing authoritative checks. It never fills an empty risk register from unrelated challenge rows. Updated post-selection checkpoint dependencies prevent incompatible reuse. No historical records are migrated.

The sanitized Run 7 retry regression checks the full five upstream records, prior-run snapshots, independent risk preservation, withheld rating, unknown target, local telemetry, persistence, reload and Markdown. Additional coverage exercises a structural retry followed by unsafe prose, unsupported schedules and a violated requirement summary.

An isolated temporary copy of the failed V7 decision completed with five mock Judge requests and no upstream requests. Both recorded checks remained unknown, the recommendation was conditional and the rating was withheld. Reload, integrity, export and equality of all five upstream stages and snapshots passed. No real model inference was run. Natural-language checks are bounded heuristics. Transport failure, persistent structural or identity defects, invalid mandatory override reasoning and unresolved final integrity errors remain fatal.

Automated verification passed with 232 tests and zero failures. The production build transformed 45 modules. To reproduce the focused checks without inference, run `node --test --test-name-pattern "Run 7 Judge-only|Judge isolates rejected prose" tests/orchestrator.test.js`, then `npm test`, `npm run build` and `git diff --check`.
