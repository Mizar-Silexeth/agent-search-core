# Core hardening task v1

## Owner

Experienced agent: `search-stack-auditor`.

## Read first

1. `docs/state/STATE.md`
2. `docs/01-架构与契约.md`
3. `docs/research/cross-line-architecture-review.md`
4. `src/types.ts`, `src/util.ts`, `src/orchestrator.ts`, `src/registry.ts`, `src/index.ts`
5. `tests/core.test.mjs`

## Allowed writes

- `src/types.ts`
- `src/util.ts`
- `src/orchestrator.ts`
- `src/registry.ts`
- `src/index.ts`
- `tests/core.test.mjs`
- `docs/research/core-remediation.md`

Do not modify providers, package.json, lockfile, or other docs.

## Required fixes

1. **F-01 score fusion**: raw provider scores are incomparable. Use per-provider rank normalization or RRF. Add a mixed-provider regression where low-scale arXiv/npm/knowledge are not starved by GitHub/security.
2. **F-02 dedupe integrity**: key by `kind + canonicalUrl`; selected content must come from one source; retain only citations whose offsets match selected content. Never merge citations across different content.
3. **Evidence validator**: content requires at least one valid citation; offset citations must satisfy `content.slice(start,end) === quote`; invalid evidence is stripped or diagnosed.
4. **F-07 budgets**: add `deadlineMs`, `maxTotalItems`, `maxDiagnostics`; return partial results with truncated/diagnostic when exceeded.
5. **F-11 error semantics**: preserve `ProviderError.code` and `retryable` in diagnostics.
6. **F-15 core validation**: validate options; fix char-budget edge; export provider registration helpers.
7. Add integration tests for fusion, dedupe/citations, deadlines, diagnostics caps, and provider isolation.

## Acceptance

```bash
npm run build
npm test
npm run typecheck
```

## Stop conditions

- Same failure twice: stop and report.
- Need provider changes: report exact files; do not edit them.
- No new subagents.
