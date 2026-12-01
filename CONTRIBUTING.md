# Contributing

Thanks for helping improve `agent-search-core`.

## Before opening a pull request

1. Check existing issues and discussions.
2. For new capabilities, read `docs/research/prior-art.md` and `docs/research/v0.3-gap.md` first.
3. Keep the core self-built or MIT/Apache-2.0/BSD. Do not copy AGPL/GPL code into the core.
4. Add tests for new behavior and a regression test for bug fixes.
5. Update `docs/state/` when a decision or module status changes.

## Development

```bash
npm install --ignore-scripts
npm run build
npm test
npm run typecheck
npm run eval
node scripts/benchmark-v3.mjs --self-test
```

## Evidence and licensing rules

- Every evidence item must preserve a verifiable source and citation contract.
- Offset citations must satisfy `content.slice(start, end) === quote`.
- Closed-source products may be studied only through public behavior, public protocols, and clean-room reimplementation.
- Do not add telemetry, hidden network calls, or mandatory cloud dependencies.

## Pull request checklist

- [ ] Tests added or updated
- [ ] Build and typecheck pass
- [ ] Benchmark impact documented when retrieval/ranking changes
- [ ] No secrets, local paths, or session identifiers
- [ ] License and third-party notices updated when needed
