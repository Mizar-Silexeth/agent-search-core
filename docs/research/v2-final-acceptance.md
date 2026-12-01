# v0.2.0 final acceptance

## Result

**PASS** for the scoped v0.2 deliverable.

## Verification

| Check | Result |
|---|---|
| `npm run build` | PASS |
| `npm test` | 208/208 PASS |
| `npm run typecheck` | PASS |
| `npm run eval` | 8/8 PASS |
| `eval-v2 --self-test` | PASS |
| Runtime dependencies | 0 |
| Full-chain integration | PASS |
| Qrels independent audit | PASS |
| Planner/retrieval independent audit | PASS |
| Research independent audit | PASS |
| Claim citation independent audit | PASS |
| CLI/MCP/DSH independent audit | PASS |
| Crawler/index independent audit | PASS |

## Delivered modules

- Independent crawler with SQLite frontier, robots, per-host rate limiting, SSRF/redirect checks, content hashing, incremental crawl, and 304 refresh.
- SQLite FTS5 index with chunk locators, content deduplication, Float32 vectors, cosine search, and persistence.
- 138 qrels cases plus 150 real historical queries; historical top results are candidates only, never automatic relevance labels.
- Deterministic and optional local-LLM query planner with hard deadlines and safe fallback.
- BM25 + cosine hybrid retrieval, weighted RRF, optional local cross-encoder rerank, and independent ablation switches.
- Multi-round research loop with coverage, budgets, stop conditions, partial results, and schema validation.
- Claim-level support/refute/neutral/unknown assessment with verifiable citations and optional local NLI.
- CLI, MCP stdio server, and DSH Host bundle.
- Package entry exports for all v0.2 APIs.

## Independent evidence

- `docs/research/crawler-index-independent.md`
- `docs/research/qrels-independent.md`
- `docs/research/planner-retrieval-independent.md`
- `docs/research/research-independent.md`
- `docs/research/claim-citation-independent.md`
- `docs/research/interfaces-independent.md`
- `docs/research/v2-integration.md`

## Known limits

- The 138-case live sweep was not run in full to avoid upstream rate limits; replay and targeted live smoke passed.
- Crawler DNS policy is request-time plus per-hop revalidation; MCP fetch uses connect-time pinning.
- LLM planner, embeddings, reranker, and NLI require optional local HTTP endpoints; deterministic/heuristic fallbacks are always available.
- Heuristic claim support does not understand complex semantics; NLI aggregation remains conservative.
- Official MCP SDK interoperability, real DSH `web_search` installation, GUI installation, and public hosting remain unverified.
- No public repository or hosted service has been launched yet.
