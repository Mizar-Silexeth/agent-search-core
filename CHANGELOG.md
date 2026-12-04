# Changelog

## Unreleased

- Add zero-dependency Python MCP SDK with search/research/fetch/crawl_status wrappers.
- Add cross-language version consistency guard and CI check.
- Add PyPI trusted-publishing workflow.

## v0.3.4

- Align MCP `serverInfo.version` with the package release version.
- Add regression assertions for MCP version metadata.

## v0.3.3

- Add `agent-search mcp` stdio command and fix MCP client configuration examples.
- Verify CLI MCP initialize handshake through the packaged bin.
- Add Glama ownership manifest and Homebrew tap distribution metadata.

## v0.3.2

- Add GitHub Pages landing page and stable website URL.
- Add static benchmark leaderboard generator and published leaderboard.
- Add `prepare` script for direct GitHub `npx` installs.
- Add roadmap, benchmark snapshot, MCP Registry guide, and citation metadata.
- Add launch kit and community health files.

## v0.3.1

- Add `agent-search` npm bin with symlink-safe execution.
- Add MCP Registry `server.json` manifest.
- Add runnable examples and npm publish workflow.
- Add GitHub Pages landing page and benchmark leaderboard work.
- Add roadmap, benchmark snapshot, MCP Registry guide, and citation metadata.
- Stabilize crawler rate-limit regression test.

## v0.3.0

- Add evidence-bound Answer Engine with verified citations and claim support.
- Add conversation-aware English/Chinese query planning.
- Add optional Playwright browser rendering.
- Add TTL/LRU exact-query cache with singleflight.
- Fix MCP research runtime integration.
- Add zero-dependency public demo and `/api/metrics`.
- Add bounded observability collector.
- Add public 138-case benchmark with 100/38 split and A0–A9 ablations.

## v0.2.0

- Add independent crawler and SQLite URL frontier.
- Add FTS5 and vector index.
- Add deterministic and optional local-LLM query planning.
- Add hybrid retrieval, RRF, reranking, and multi-round research.
- Add claim-level citation support.
- Add CLI, MCP stdio server, and DSH adapter.
- Add 138 qrels and 150 sanitized historical queries.
