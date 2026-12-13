# FORKCAST — Codex Evidence Pack

**Project:** FORKCAST — Explore Decisions Before You Commit  
**Repository:** https://github.com/Adithya17-star/FORKCAST  
**Release preparation branch:** `forkcast-v2`
**Evidence status:** Repository-backed project evidence is documented below. Items that require information only available in the author's Codex account or local machine are explicitly marked for confirmation.

## 1. Project overview

FORKCAST is a local-first decision-intelligence workspace. A user describes a difficult decision, context, objectives, constraints, and alternatives. The application runs a six-stage workflow that generates strategies, compares them, challenges assumptions, revises options, simulates possible outcomes, and produces an inspectable decision brief.

The project is designed to make the reasoning process and uncertainty more visible than a single chat answer. It is a decision-support tool; model-generated scores and scenarios are estimates, not objective measurements or guaranteed forecasts.

## 2. Challenge lifecycle evidence

The challenge asks participants to follow Understand, Plan, Build, Test, Review, Document, Ship, and Automate. The sections below map the implemented project and available repository evidence to those stages.

### Stage 1 — Understand

**Problem identified:** Important decisions involve competing options, incomplete information, assumptions, risks, and uncertain outcomes. A one-shot answer can hide how a recommendation was reached and make alternatives difficult to compare.

**Product response:** Make the decision process inspectable. Preserve the individual analysis stages, compare alternatives on a common score scale, record challenges and their resolutions, and show uncertainty and next actions.

**Intended use:** Individual decision-makers evaluating a personal, educational, or professional choice. FORKCAST is local-first and intended for one local user.

**Repository evidence:**
- [README — product overview and capabilities](../README.md)
- [Architecture — decision lifecycle and trust boundaries](../ARCHITECTURE.md)

**Author confirmation to add before submission:** Record the actual date the project was started and confirm it falls within the challenge's permitted window. Do not substitute the workshop attendance date for the project start date.

### Stage 2 — Plan

**Architecture selected:**
- React 19 + Vite 6 browser client.
- Node.js + Express 5 backend.
- REST API for settings and decision records.
- Server-Sent Events (SSE) for live workflow progress.
- Ollama local HTTP API for model inference.
- Optional SearXNG JSON search and bounded retrieval for research leads.
- Local JSON persistence with atomic replacement.
- Loopback-only default listener at `127.0.0.1`.

**Workflow plan:** Six sequential specialist stages with explicit handoffs and validation:
1. Strategist — generate 2–4 candidate strategies.
2. Analyst — compare options and identify risks, assumptions, and unknowns.
3. Devil's Advocate — challenge weaknesses and failure conditions.
4. Strategist Revision — revise the original strategies in response to challenges.
5. Simulator — explore optimistic, realistic, and pessimistic outcomes for viable strategies.
6. Judge / Orchestrator — weigh the complete record and produce the final report.

**Engineering constraints:** Keep inference local; do not require paid hosted model APIs; validate user input and model outputs; treat retrieved web material as unverified; do not expose prompts, environment values, or internal configuration through public API responses.

**Repository evidence:**
- [Architecture](../ARCHITECTURE.md)
- [API contract](API.md)
- [Agent and repository rules](../AGENTS.md)

### Stage 3 — Build

**Implemented capabilities:**
- Six-stage decision workflow with structured outputs and cross-stage validation.
- Strategy comparison, original-to-revised strategy lineage, and deterministic score ranking.
- Adversarial challenges with explicit accepted/rejected resolutions.
- Scenario analysis for viable strategies.
- Final report containing recommendation, trade-offs, disagreements, risks, assumptions, uncertainties, and next actions.
- Optional bounded SearXNG research; source material is identified as unverified and intended for human review.
- Live progress through SSE, cancellation, and failed-stage retry.
- Local decision history, search/filter/edit/rerun/delete operations, Markdown export, and print-to-PDF.
- Settings to inspect the local Ollama connection and installed models.

**Technology:** React 19, Vite 6, Node.js, Express 5, SSE, Ollama, optional SearXNG, local JSON persistence, and the Node.js built-in test runner.

**Repository evidence:**
- [Application source](../src/)
- [Backend source](../backend/)
- [API documentation](API.md)
- [README](../README.md)

### Stage 4 — Test

The repository includes automated tests using Node.js's built-in test runner. The documented test coverage includes validation, persistence and recovery, orchestration, agent handoffs, retries, cancellation, research handling, and API routes.

**Verified local release checks**

Local release checks passed with 234 tests, zero failures and a successful production build. The npm audit reported zero known vulnerabilities at check time. Headless Chrome loaded the existing report at 1440 × 960 and 390 × 844 and produced an 11-page A4 PDF in memory. All nine comparison rows rendered without detected horizontal overflow. Print used three full-width stacked sections. No model was invoked during release verification.

**Saved live benchmark**

The saved V7 benchmark using local Ollama with `qwen3:4b` completed all six stages across retries. Six of nine strategy outcomes passed validation. Optimistic and pessimistic each had three validated outcomes. The realistic scenario had none. The recommendation remained conditional, both financial checks (cash reserve and monthly revenue) were unknown, and the evidence rating was withheld. This is one observed completion with evidence gaps. It establishes neither financial accuracy nor reliability across models.

**Commands:**
```powershell
npm test
npm run build
```

**Important test boundary:** The automated suite uses a fake inference client. The live benchmark and the automated suite are separate evidence. Optional SearXNG retrieval was not tested in this release pass.

**Repository evidence:**
- [Automated tests](../tests/)
- [Test and build scripts](../package.json)
- [README — testing notes](../README.md)

### Stage 5 — Review

The development rules and project documentation describe a human-directed, iterative review process. The author directed and reviewed changes to the workflow, schemas, validation, model configuration, research handling, persistence, and report presentation. Automated tests were used to detect regressions in the core behavior.

**Review principles encoded in the repository:**
- Do not present placeholder text as an executed agent result.
- Keep agent schemas aligned with the orchestrator's expected outputs.
- Validate model output before persistence or downstream use.
- Keep secrets, prompts, filesystem paths, and internal configuration out of public API responses.
- Preserve atomic local persistence and loopback-only defaults.
- Update tests and API documentation when agent stages change.

**Repository evidence:**
- [AGENTS.md](../AGENTS.md)
- [Architecture — trust boundaries and limitations](../ARCHITECTURE.md)
- [Automated tests](../tests/)

**Review evidence limitation:** This document does not claim that a GitHub pull request review, an `@codex review` action, or a formal security audit took place. Add links or screenshots only if those actions were actually performed.

### Stage 6 — Document

Project documentation committed to the repository includes:
- `README.md` — overview, capabilities, requirements, setup, usage, testing, and development notes.
- `ARCHITECTURE.md` — runtime architecture, workflow, research boundaries, modules, persistence, and trust boundaries.
- `docs/API.md` — REST endpoints, request/response behavior, SSE events, and validation rules.
- `AGENTS.md` — repository-specific development constraints and quality rules.
- `SUBMISSION.md` — project description, technology summary, local setup, and demo video plan.
- `docs/CODEX_EVIDENCE_PACK.md` — this challenge lifecycle evidence map.

### Stage 7 — Ship

**Current delivery format** — Source and a prebuilt local ZIP. The [package guide](../RELEASE.md) covers installation without development dependencies. Neither local decisions nor private reports are included.

**Local setup (Windows PowerShell):**
```powershell
npm ci
ollama pull qwen3:4b
npm run dev
```

Open `http://127.0.0.1:5173`. Ensure the Ollama application is running, then use Settings to test the connection and selected model.

For a production build and local production server:
```powershell
npm run build
npm start
```

**Shipping status:** The source repository is public and contains the application, tests, and setup instructions. No hosted live deployment or published GitHub release is claimed in this evidence pack. The runnable local setup is the current delivery path.

**Repository:** https://github.com/Adithya17-star/FORKCAST

### Stage 8 — Automate

**Existing developer automation:**
- `npm run dev` starts the Express backend and Vite frontend together through `concurrently`.
- `npm test` runs the automated Node.js test suite.
- `npm run build` runs the Vite production build.
- `npm start` starts the production Express server, which serves the built client and API.

**Repository evidence:** [package.json](../package.json)

The [GitHub Actions workflow](../.github/workflows/ci.yml) uses read-only repository permissions to install from the lockfile, run tests and build the production client. It runs on pushes, pull requests and manual dispatch. Hosted execution awaits publication. Deployment remains manual.

## 3. Models and AI services used

### Application inference model

- **Runtime:** Ollama running locally.
- **Configured/default model:** `qwen3:4b`.
- **Purpose:** Generates the structured outputs for the six FORKCAST workflow stages.
- **Hosted model API:** Not required by the application.
- **Optional research service:** SearXNG, configured separately; it supplies bounded research leads and is not an inference model.

### Coding assistant

- **Tool:** OpenAI Codex, used in the iterative, human-directed development workflow described in the README.
- **Codex model / effort as reported by the author:** The supplied Codex screenshot shows the model selector as **“6 Luna”** and the selected thinking effort as **“High.”** Record this as **Luna — High** (screenshot evidence supplied by the author). The screenshot does not establish a more specific underlying model identifier, so do not infer one. Do not confuse the Codex model label with the application runtime model `qwen3:4b`.
- **Codex session link or identifier:** Add only if the challenge organizer requests it and the actual session information is available. Do not fabricate a session ID.

## 4. Evidence capture checklist

Before submitting, attach genuine screenshots or links where the form or organizers expect visual proof:

- [ ] Codex conversation or project view showing the actual development work.
- [x] Codex model selector and thinking effort captured in the supplied screenshot: “6 Luna” / “High”.
- [ ] FORKCAST home/dashboard.
- [ ] Settings page showing the connected local Ollama model `qwen3:4b`.
- [ ] A real completed run showing all six stages.
- [ ] Final report with strategy comparison, challenge resolutions, scenario analysis, and next actions.
- [ ] Terminal output showing `npm test` and `npm run build` from the final submitted commit.
- [ ] Public repository and this evidence-pack page.
- [ ] Confirm the challenge's workshop attendance date and project-start eligibility window.

Use a non-sensitive demonstration decision. Do not include API keys, credentials, private data, or confidential employer/customer information in screenshots or repository files.

## 5. Submission details to confirm

- Workshop attendance date: enter the actual date attended.
- Project start date: confirm it is within the challenge window.
- Project title: FORKCAST — Explore Decisions Before You Commit.
- Repository URL: https://github.com/Adithya17-star/FORKCAST
- Evidence pack URL after branch publication: https://github.com/Adithya17-star/FORKCAST/blob/forkcast-v2/docs/CODEX_EVIDENCE_PACK.md
- Live project URL / runnable release: use the public repository and its README setup instructions as the current runnable local delivery reference, unless a hosted deployment or release is created before submission.
- Codex model / effort: screenshot shows “6 Luna” with “High” selected; use that exact visible wording if the form asks.

## 6. Limitations and honest claims

FORKCAST is a local, single-user decision-support application. It does not currently claim hosted multi-user operation, authentication, calibrated forecasting, or guaranteed correctness. External research can be incomplete or inaccurate. Model outputs require human judgment.

This evidence pack documents what is present in the repository and distinguishes author-reported local checks from independently verified results. Update it if the implementation, verification results, deployment status, or challenge evidence changes.
