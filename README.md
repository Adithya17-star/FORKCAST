# FORKCAST

**Explore a decision before you commit to it.**

FORKCAST is a local-first decision-intelligence workspace. It turns a complex choice into a traceable six-stage analysis: strategy generation, comparative evaluation, adversarial challenge, strategy revision, scenario simulation, and a final decision brief.

Unlike a one-shot chat response, FORKCAST preserves each stage, validates structured outputs and cross-stage references, compares alternatives on a common score scale, and records why challenges were accepted or rejected.

## What it does

- **Six-stage decision workflow:** Strategist, Analyst, Devil's Advocate, Strategist Revision, Simulator, and Judge/Orchestrator.
- **Evidence-aware research:** optionally queries a local SearXNG instance, retrieves a bounded set of public pages, and supplies the resulting research leads to the agents. External material is treated as unverified evidence, not unquestioned fact.
- **Comparable alternatives:** evaluates every proposed strategy, keeps original-to-revised strategy lineage, and validates rankings and references.
- **Adversarial review:** records concrete weaknesses, failure conditions, mitigations, and explicit challenge resolutions.
- **Scenario analysis:** generates optimistic, realistic, and pessimistic outcomes for each strategy classified as viable.
- **Inspectable reports:** includes the recommendation, score review, agent disagreements, risks, assumptions, uncertainties, scenarios, and next actions.
- **Local-first inference and storage:** runs models through Ollama and stores decision history on the user's device.
- **Live workflow:** streams stage progress, supports cancellation and failed-stage retry, and allows reports to be exported as Markdown or printed to PDF.

## Requirements

- Node.js 20 or newer and npm
- [Ollama](https://ollama.com/download)
- A local Ollama model (default: `qwen2.5:3b`)
- Optional: a running [SearXNG](https://docs.searxng.org/) instance for external research. The default endpoint is `http://127.0.0.1:8080`.

FORKCAST does not require a paid model API key. If SearXNG is unavailable, analysis continues using local-model reasoning and clearly records that external research was unavailable.

## Install and run (Windows PowerShell)

From the repository directory:

```powershell
npm install
ollama pull qwen2.5:3b
Copy-Item .env.example .env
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
3. Select **New decision** and describe the decision, context, objectives, constraints, and alternatives.
4. Follow the six live stages. You can cancel an active run; completed stage outputs remain saved.
5. Review the decision fork map and final report, including research availability and source links.
6. Export the report as Markdown or use **Print / Save PDF**.
7. Reopen, search, filter, edit, rerun, or delete saved decisions in **Decision history**.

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

The automated suite uses a fake inference client and covers validation, persistence and recovery, orchestration, agent handoffs, retries, cancellation, research handling, and API routes. A real end-to-end run with Ollama and (optionally) SearXNG is still needed to validate the installed model and local environment.

## Architecture and data

- **Frontend:** React + Vite
- **Backend:** Node.js + Express REST API and Server-Sent Events
- **Inference:** local Ollama HTTP API
- **Research:** optional SearXNG JSON API plus bounded direct page retrieval
- **Persistence:** local JSON store at `data/forkcast.json`, using atomic replacement
- **Default binding:** `127.0.0.1`

Decision records, stage outputs, settings, and reports are stored locally. Search queries are sent to the configured SearXNG instance; that instance may forward queries to its configured search providers. When research is enabled, the backend also retrieves selected public pages. Do not submit secrets or sensitive personal information in decision prompts.

FORKCAST is designed for one local user. It does not provide authentication, multi-user access control, or a hosted deployment security model. Model-generated scores and scenarios are decision-support estimates, not objective measurements or guaranteed forecasts. External sources can be incomplete, outdated, or wrong.

## Development with Codex

Document the actual collaboration used for this submission here before submitting:

- Which features Codex helped implement or debug.
- Which product, architecture, and UX decisions were made and reviewed by the project author.
- How tests, build output, and real application behavior were used to verify changes.
- The relevant Codex session should be supplied through the competition's required `/feedback` session ID field; do not invent or substitute an ID.
