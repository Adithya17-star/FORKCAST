# FORKCAST

**Explore a decision before you commit to it.**

FORKCAST is a local-first decision-intelligence workspace. It turns a complex choice into a traceable six-stage analysis: strategy generation, comparative evaluation, adversarial challenge, strategy revision, scenario simulation, and a final decision brief.

Unlike a one-shot chat response, FORKCAST preserves each stage, validates structured outputs and cross-stage references, compares alternatives on a common score scale, and records why challenges were accepted or rejected.

## What it does

- **Six-stage decision workflow:** Strategist, Analyst, Devil's Advocate, Strategist Revision, Simulator, and Judge/Orchestrator.
- **Evidence-aware research:** optionally queries a local SearXNG instance, retrieves a bounded set of public pages, and supplies the resulting research leads to the agents. External material is treated as unverified evidence, not unquestioned fact.
- **Comparable alternatives:** evaluates every proposed strategy, keeps original-to-revised strategy lineage, and validates rankings and references.
- **Adversarial review:** records weaknesses and failure conditions, and tracks mitigation status independently from accepting or rejecting a challenge.
- **Scenario analysis:** explores optimistic, realistic, and pessimistic outcomes for every revised option.
- **Decision integrity:** checks hard constraints and objectives against comparable estimates, computes supported fixed-cost baselines, and surfaces unknowns and conflicts alongside the recommendation.
- **Inspectable reports:** includes the recommendation, score review, agent disagreements, risks, assumptions, uncertainties, scenarios, and next actions.
- **Interactive decision intelligence:** compare strategy evidence, adjust weighted priorities, test ranking sensitivity, and explore financial or structured non-financial what-if cases without inference.
- **Local-first inference and storage:** runs models through Ollama and stores decision history on the user's device.
- **Live workflow:** streams stage progress, supports cancellation and failed-stage retry, and allows reports to be exported as Markdown or printed to PDF.

## Release verification

The saved V7 benchmark using local Ollama with `qwen3:4b` completed all six stages across retries. Six of nine strategy outcomes passed validation. Optimistic and pessimistic each had three validated outcomes. The realistic scenario had none. The recommendation remained conditional, both financial checks (cash reserve and monthly revenue) were unknown, and the evidence rating was withheld. This is one observed completion with evidence gaps. It establishes neither financial accuracy nor reliability across models.

Local release checks passed with 234 tests, zero failures and a successful production build. The npm audit reported zero known vulnerabilities at check time. Headless Chrome loaded the existing report at 1440 × 960 and 390 × 844 and produced an 11-page A4 PDF in memory. All nine comparison rows rendered without detected horizontal overflow. Print used three full-width stacked sections. No model was invoked during release verification.

## Run the prebuilt package

Extract `FORKCAST-V2-local.zip` to a new directory and follow [RELEASE.md](RELEASE.md). Run `npm ci --omit=dev` and `npm start` from the extracted directory. The client is already built. Ollama and the model are installed separately. No environment file is required.

## Requirements

- Node.js 22 or newer and npm
- [Ollama](https://ollama.com/download)
- A local Ollama model (default: `qwen3:4b`)
- Optional: a running [SearXNG](https://docs.searxng.org/) instance for external research. The default endpoint is `http://127.0.0.1:8080`.

FORKCAST does not require a paid model API key. If SearXNG is unavailable, analysis continues using local-model reasoning and clearly records that external research was unavailable.

## Install and run (Windows PowerShell)

From the repository directory:

```powershell
npm ci
ollama pull qwen3:4b
npm run dev
```

Open <http://127.0.0.1:5173>.

The development command starts the Express API and Vite client. Vite proxies `/api` requests to Express at `http://127.0.0.1:3001`. Ollama must be running locally. If it is not, start the Ollama application.

### Optional web research

Start SearXNG separately and make its JSON search endpoint reachable from the FORKCAST backend. By default, FORKCAST calls:

```text
http://127.0.0.1:8080/search?q=<query>&format=json
```

Set `SEARXNG_BASE_URL` in `.env` if your instance uses a different address. Search is bounded to five results; page retrieval is size- and time-limited. Redirects and private/local target URLs are rejected. Search results and retrieved page content are still unverified and should be checked before acting on important claims.

## Use FORKCAST

1. Open **Settings** and test the Ollama connection.
2. Select an installed model and choose the reasoning detail.
3. Select **New decision** and describe the decision, context, objectives, constraints, and alternatives. Use **Structured measurements** for thresholds and facts that need an exact metric, unit, and month.
4. Follow the six live stages. You can cancel an active run; completed stage outputs remain saved.
5. Review the decision fork map and final report. Check whether the suggested strategy is conditional, and review the violated or unknown requirements, evidence conflicts, and remaining mitigations.
6. Open **Explore this decision** in a completed report. Use **Comparison** for saved evidence, **Decision matrix** to change priorities, **Sensitivity** to see weight thresholds, or **What-if** to change assumptions. Exploratory settings are stored separately in that browser. **Reset all exploratory settings** restores the original starting point.
7. Export the saved report as Markdown or use **Print / Save PDF**.
8. Reopen, search, filter, edit, rerun, or delete saved decisions in **Decision history**.

## Production

```powershell
npm run build
npm start
```

The production server serves the compiled client and API at <http://127.0.0.1:3001>.

## Tests

```powershell
npm test
```

The automated suite uses a fake inference client and covers validation, persistence and recovery, orchestration, agent handoffs, retries, cancellation, research handling, and API routes. The [CI workflow](.github/workflows/ci.yml) runs locked installation, tests and the production build on Node.js 22. Hosted execution is pending publication. Automated tests use synthetic fixtures and do not exercise a live model.

### Manually verify decision integrity

1. Run `npm run dev` and confirm **Settings → Test connection** succeeds with `qwen3:4b`.
2. Create a fictional startup decision with these context lines: `Starting capital: INR 1,000,000`, `Monthly fixed operating expenses: INR 120,000`, and `Decision horizon: six months`. Put `Minimum ending cash reserve: INR 200,000` and `No additional debt or external funding` on separate constraint lines. Set the objective to `Target monthly revenue by month six: INR 200,000` and enter the AI product, consulting, and hybrid alternatives.
3. After the Strategist stage, open **Agent workspace** and find **Decision integrity**. Confirm the six-month fixed expenses are INR 720,000, remaining capital is INR 280,000, additional spending capacity is INR 80,000, and month-three remaining capital is INR 640,000. These results come from the inputs and the stated baseline assumptions. Model estimates can vary between runs.
4. Compare the assessment in **Decision fork map**, **Final report**, the Markdown export, and **Print / Save PDF**. Verify that unknown funding compliance stays visible, that all revised paths have three scenario rows with validated outcomes or explicit evidence gaps, and that any conditional recommendation includes its outstanding checks. In a version 5 report, **Arithmetic checks** shows the claimed and computed results when arithmetic differs. Target restatements and unreconciled measurements appear with their evidence labels. Reopen an older decision from history and confirm its original report is readable.

## Architecture and data

- **Frontend:** React + Vite
- **Backend:** Node.js + Express REST API and Server-Sent Events
- **Inference:** local Ollama HTTP API
- **Research:** optional SearXNG JSON API plus bounded direct page retrieval
- **Persistence:** local JSON store at `data/forkcast.json`, using atomic replacement
- **Default binding:** `127.0.0.1`

Keep the entire data directory, telemetry, checkpoints, environment files, credentials, and private exports out of shared packages. Decision records, stage outputs, settings, and reports are stored locally. Search queries are sent to the configured SearXNG instance; that instance may forward queries to its configured search providers. When research is enabled, the backend also retrieves selected public pages. Do not submit secrets or sensitive personal information in decision prompts.

FORKCAST is designed for one local user. It does not provide authentication, multi-user access control, or a hosted deployment security model. Model-generated scores and scenarios are decision-support estimates, not objective measurements or guaranteed forecasts. External sources can be incomplete, outdated, or wrong.

## Development with Codex

FORKCAST was developed through an iterative, human-directed workflow with OpenAI Codex as the coding assistant. The project author defined the product goal and made the final decisions about the six-stage decision workflow, local-first inference, research boundaries, persistence, and user experience. Codex supported repository exploration, implementation and refinement across the React client and Express backend, debugging, and the creation and refinement of automated tests.

The collaboration emphasized reviewable engineering rather than accepting generated code blindly:

- The author reviewed and directed changes to the agent workflow, schemas, validation rules, model configuration, research handling, persistence, and report presentation.
- Automated tests were run throughout development to catch regressions in validation, orchestration, persistence, retries, cancellation, and API behavior.
- The production client was built with Vite before submission preparation.
- The final local runtime uses Ollama with the `qwen3:4b` model; no paid hosted model API is required.

Codex session evidence and any session identifier requested by the competition must be supplied from the actual Codex project conversation. No session ID is fabricated or included in this repository.
