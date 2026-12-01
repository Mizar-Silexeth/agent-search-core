Title: Show HN: agent-search-core – local-first evidence search for agents

I built `agent-search-core` because most agent search stacks return opaque links or depend on a hosted API. This project keeps the retrieval path local and makes every answer inspectable.

It includes:

- eight vertical providers: GitHub, npm, arXiv, docs, security, RSS, sites, and local knowledge;
- an independent crawler with optional Playwright rendering;
- SQLite FTS5 + vector retrieval, RRF, reranking, and multi-round research;
- grounded answers with verbatim `[n]` citations and claim-support labels;
- conversation-aware query planning;
- CLI, MCP stdio server, DSH bundle, and a zero-dependency public demo;
- a reproducible 138-case benchmark with base/enhanced and A0–A9 ablations.

The core has zero runtime dependencies. Playwright is optional. Closed-source products were used only as public behavior references; the implementation is self-built or permissively licensed.

Demo: https://compute-integrity-soccer-parks.trycloudflare.com

Repo: https://github.com/Mizar-Silexeth/agent-search-core

I would especially like feedback on the evidence contract, the benchmark design, and which integrations would make this useful in real agent stacks.
