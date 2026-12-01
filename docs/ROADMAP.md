# Roadmap

## v0.3.x — distribution and adoption

- npm publication and verified `npx agent-search` install.
- MCP Registry publication.
- GitHub Pages landing page and benchmark leaderboard.
- Stable demo URL or documented quick-tunnel rotation.
- Launch posts and community feedback triage.

## v0.4 — answer quality

- Stronger multi-hop answer planning and evidence selection.
- Optional local NLI judge with calibrated confidence and judge agreement reporting.
- Claim-level streaming citations with code-block and table handling.
- Answer-level ablation: extractive vs local LLM vs rerank vs research.
- Larger live benchmark with paired repeats and confidence intervals.

## v0.5 — ecosystem integrations

- Python SDK with the same evidence and citation contracts.
- LangChain and LlamaIndex adapters.
- Declarative provider manifest with permissions and version negotiation.
- Docker image and Homebrew formula.
- MCP client examples for Claude Desktop, Cursor, and DSH.

## v0.6 — scale and operations

- Persistent semantic cache with pluggable storage.
- Distributed crawl frontier and index sharding.
- OpenTelemetry-compatible metrics export.
- Stable named tunnel deployment guide.
- Private holdout benchmark submission service.

## Non-goals

- Building a general-purpose web index comparable to Google.
- Copying proprietary ranking algorithms or bypassing hosted API controls.
- Replacing SearXNG inside the core; SearXNG remains an optional adapter.
- Adding AGPL/GPL code to the core.
