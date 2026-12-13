# Run the FORKCAST local release

The ZIP includes the compiled browser client and the Express backend. Use a new, writable directory. Keep any existing installation and its data directory separate.

1. Install Node.js 22 LTS or newer with npm and [Ollama](https://ollama.com/download). Start Ollama.
2. Extract the ZIP. In PowerShell, open the directory containing `package.json`.
3. Run the following commands. The first two need internet access on a fresh installation. Skip the model download if you already have it.

```powershell
npm ci --omit=dev
ollama pull qwen3:4b
npm start
```

Open <http://127.0.0.1:3001> and use **Settings → Test connection**. The local model service defaults to <http://127.0.0.1:11434>. No environment file, build step, model key or external research service is required. If needed, set the request timeout before starting, for example with `$env:OLLAMA_TIMEOUT_MS = '450000'`.

Press Ctrl+C to stop. For later launches, start Ollama and run `npm start` again in the same directory. Use only one server per data directory. Check that your shell has no inherited `DATA_DIR` override if you want a new, empty history.

The application creates private local records in `data/`. Keep that directory, any configuration, browser storage, and report exports out of published archives. Optional SearXNG research can send queries outside your machine.

## Reading a report

Read the requirement checks before committing to a strategy. An unknown result leaves feasibility unresolved. Historical agent rationales can conflict with the checks. A conditional recommendation requires further verification. An incomplete comparison can withhold the evidence rating or prevent selection.

The saved V7 benchmark completed six stages with six of nine validated outcomes. Both financial checks remained unknown, the recommendation was conditional and the rating was withheld. This single example does not establish financial accuracy or reliability across models. The release contains no benchmark history.
