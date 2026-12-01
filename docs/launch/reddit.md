## r/LocalLLaMA

I built a local-first evidence search core for agents: crawler + FTS5/vector index + hybrid retrieval + multi-round research + grounded answers with verbatim citations and claim-support labels. Zero runtime dependencies; Playwright is optional. CLI/MCP/DSH included.

Demo: https://compute-integrity-soccer-parks.trycloudflare.com
Repo: https://github.com/Mizar-Silexeth/agent-search-core

The public benchmark has 138 qrels, a 100/38 split, base/enhanced comparison, and A0–A9 ablations. Looking for feedback on local model integrations and benchmark coverage.

## r/MachineLearning

`agent-search-core` is an evidence-first search/orchestration library for agents. It separates Search from answer generation, validates every citation against source content, and reports unsupported/neutral claims instead of hiding them. It supports deterministic and optional local-LLM planning/answering with hard fallbacks.

Repo: https://github.com/Mizar-Silexeth/agent-search-core

## r/programming

I wanted an agent search stack where the evidence path is inspectable and not tied to a paid hosted API. The result includes an independent crawler, SQLite FTS5/vector index, provider-aware RRF, optional browser rendering, caching, research loops, grounded answers, MCP, CLI, DSH, and a public benchmark. Core runtime dependencies: zero.

Repo: https://github.com/Mizar-Silexeth/agent-search-core
Demo: https://compute-integrity-soccer-parks.trycloudflare.com
