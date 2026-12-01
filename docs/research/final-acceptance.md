# Final acceptance — agent-search-core v0.1.0

## Result

**PASS** for the scoped deliverable: eight vertical providers, shared evidence core, deterministic evaluation, and independent verification.

## Verification

| Check | Result |
|---|---|
| `npm run build` | PASS |
| `npm test` | 116/116 PASS |
| `npm run typecheck` | PASS |
| `npm run eval` | 8/8 PASS, 0 failed, 0 unverified |
| `npm run eval -- --live` | 3/8 PASS, 0 failed, 5 UNVER |
| Runtime dependencies | 0 |
| License audit | PASS with documented upstream-terms caveats |

## Provider acceptance

| Provider | Tests | Independent result |
|---|---:|---|
| GitHub | 13/13 | PASS |
| npm | 15/15 | PASS |
| Arxiv | 14/14 | PASS |
| Official docs | 12/12 | PASS |
| Security advisories | 17/17 | PASS |
| RSS news | 11/11 | PASS |
| User sites | 18/18 | PASS |
| Local knowledge | 16/16 | PASS |

## Core acceptance

Independent probes confirmed:

- RRF prevents high-scale GitHub/security scores from starving arXiv/npm/knowledge.
- Dedupe keeps `kind + canonical URL` and selects content/citations atomically.
- Evidence validator rejects invalid offsets and zero-citation content.
- Global deadline truncates hanging providers.
- Item and diagnostic budgets are enforced.
- `ProviderError.code/retryable/provider` survive orchestration.

## License and dependency boundary

- Core and providers: self-built, zero runtime dependencies.
- Dev dependencies: TypeScript (Apache-2.0), `@types/node` (MIT).
- No AGPL/GPL/custom-licensed code copied.
- No Exa/Tavily runtime dependency.
- No SearXNG core dependency.

## Known limits

- Live upstream quality and availability vary; `--live` reports UNVER instead of hiding failures.
- No independent web crawler/index yet; this release is a vertical evidence-search core.
- No public hosted service or telemetry.
- Local knowledge uses SQLite FTS5 when available and a memory fallback.
