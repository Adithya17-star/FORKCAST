# FORKCAST — Submission Pack

## Codex Evidence Pack

The challenge lifecycle evidence for Understand, Plan, Build, Test, Review, Document, Ship, and Automate is documented in [docs/CODEX_EVIDENCE_PACK.md](docs/CODEX_EVIDENCE_PACK.md). It also records model usage, local setup, verification boundaries, and the remaining author-confirmation items.

## Project title

FORKCAST — Explore Decisions Before You Commit

## Tagline

Every decision creates a path. Explore where yours could lead.

## Short description

FORKCAST is a local-first decision-intelligence workspace that turns a complex choice into a structured, six-stage evaluation. It generates alternatives, compares them, challenges assumptions, revises strategies, simulates outcomes, and produces an inspectable decision brief — using a local Ollama model rather than a paid hosted AI API.

## Full project description

Important decisions are rarely solved by a single answer. They involve competing strategies, incomplete information, hidden assumptions, risks, and uncertain outcomes. A typical chat response may offer advice, but it is difficult to inspect how that advice was reached or compare several options consistently.

FORKCAST makes the decision process visible.

The user describes a decision, objectives, context, constraints, and alternatives. A six-stage agent workflow then:

1. **Strategist** generates two to four viable approaches.
2. **Analyst** compares the approaches and identifies evidence, risks, assumptions, and unknowns.
3. **Devil's Advocate** challenges weaknesses and failure conditions.
4. **Strategist Revision** updates the original approaches in response to those challenges.
5. **Simulator** classifies viable approaches and explores optimistic, realistic, and pessimistic outcomes for each.
6. **Judge / Orchestrator** weighs available evidence and can defer selection or issue a conditional recommendation with trade-offs, disagreements, risks, uncertainties, and next actions.

FORKCAST preserves the stages and their outputs, validates structured responses and cross-stage references, and records how challenges were resolved. This makes the result more inspectable than a one-shot AI answer.

The application runs locally. Its React and Vite frontend communicates with a Node.js and Express backend through REST endpoints and Server-Sent Events. The backend uses Ollama for local inference (the project's intended model is `qwen3:4b`) and can optionally use a local SearXNG instance for bounded external research. Research sources are shown as leads for human review, not treated as verified facts. Decision history is stored in a local JSON file. Reports can be exported as Markdown or printed to PDF.

FORKCAST is a decision-support tool, not a substitute for expert advice. Model-generated scores and scenarios are estimates, not objective measurements or guaranteed forecasts.

## Main features

- Six-stage multi-agent decision workflow
- Two to four competing strategies with common-scale evaluation
- Adversarial challenges, mitigations, and explicit resolutions
- Original-to-revised strategy lineage
- Optimistic, realistic, and pessimistic scenario analysis for viable strategies
- Final report with recommendation, trade-offs, disagreements, risks, assumptions, uncertainties, and next actions
- Optional SearXNG research with bounded retrieval and source links
- Live stage progress, cancellation, and failed-stage retry
- Local decision history and report export
- Local Ollama inference; no paid model API key required

## Technology

- React 19 and Vite 6
- Node.js and Express 5
- Server-Sent Events for live workflow progress
- Ollama local inference — `qwen3:4b`
- Optional SearXNG research
- Local JSON persistence
- Node.js built-in test runner

## Run locally

Requirements: Node.js 22+, npm, and Ollama with `qwen3:4b` installed.

```powershell
npm ci
ollama pull qwen3:4b
npm run dev
```

Open http://127.0.0.1:5173. In Settings, test the Ollama connection and confirm the selected model is `qwen3:4b`.

Optional research requires a reachable SearXNG JSON endpoint at the configured `SEARXNG_BASE_URL`.

Run automated checks:

```powershell
npm test
npm run build
```

## Verified release evidence

The saved V7 benchmark using local Ollama with `qwen3:4b` completed all six stages across retries. Six of nine strategy outcomes passed validation. Optimistic and pessimistic each had three validated outcomes. The realistic scenario had none. The recommendation remained conditional, both financial checks (cash reserve and monthly revenue) were unknown, and the evidence rating was withheld. This is one observed completion with evidence gaps. It establishes neither financial accuracy nor reliability across models.

Local release checks passed with 234 tests, zero failures and a successful production build. The npm audit reported zero known vulnerabilities at check time. Headless Chrome loaded the existing report at 1440 × 960 and 390 × 844 and produced an 11-page A4 PDF in memory. All nine comparison rows rendered without detected horizontal overflow. Print used three full-width stacked sections. No model was invoked during release verification.

The [prebuilt package guide](RELEASE.md) covers production installation and startup. The package excludes personal records and exported reports. [GitHub Actions](.github/workflows/ci.yml) is configured for tests and builds. A remote workflow result is pending.

## Demo video plan (about 2 minutes 30 seconds)

**0:00–0:15 — The problem**

Narration: “Big decisions are rarely about finding one answer. They're about comparing paths, questioning assumptions, and understanding what could happen next. FORKCAST makes that process visible.”

On screen: FORKCAST dashboard and project title.

**0:15–0:35 — Enter a decision**

Narration: “Describe a real decision, add the context and constraints, and start the analysis. FORKCAST runs locally through Ollama.”

On screen: New decision form; show a concise, non-sensitive demo decision.

**0:35–1:15 — Show the workflow**

Narration: “Six stages work through the decision: strategy generation, comparative analysis, adversarial challenge, revision, scenario simulation, and final judgment. Progress streams live as each stage completes.”

On screen: Live workspace and completed stage indicators. Briefly show multiple strategies and a challenge resolution.

**1:15–1:55 — Inspect the decision brief**

Narration: “The final report brings the alternatives together. You can inspect the recommendation, score review, disagreements, risks, assumptions, uncertainties, scenarios, and next actions. The goal is not to hide uncertainty, but to make it easier to examine.”

On screen: Scroll the actual completed report; show strategy comparison and scenario outcomes.

**1:55–2:15 — Research and local-first design**

Narration: “When enabled, local SearXNG research adds source links for human review. Inference and decision history stay on the user's machine. FORKCAST does not require a paid hosted model API.”

On screen: Research section with sources if available; Settings showing Ollama and `qwen3:4b`.

**2:15–2:30 — Close**

Narration: “FORKCAST. Explore a decision before you commit to it.”

On screen: Product name, tagline, and GitHub repository URL.

## Final capture checklist

- Record the actual application, not a mockup.
- Show the Settings page with the connected `qwen3:4b` model.
- Use a non-sensitive demo decision.
- Capture all six completed stages and the actual final report.
- Include source links only if SearXNG research completed successfully.
- Keep the video under the competition's stated duration limit, if one is specified.
- Confirm the competition's own submission form and deadline before submitting.
