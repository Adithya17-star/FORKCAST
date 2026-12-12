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

The next safe action after review and approval is to restart the updated ForkCast app, open V7 decision `bc31e9b2-6370-414c-862d-5df3bffc9533`, and choose **Retry failed stage** in the Agent workspace.
