# Remediation task contract v1

## Role

You are fixing one verified defect in `agent-search-core`. This is not a greenfield task.

## Read first

1. `docs/state/STATE.md`
2. `docs/01-架构与契约.md`
3. `docs/research/cross-line-architecture-review.md`
4. Your provider's `docs/research/providers/<id>.md` and `<id>-verify.md`
5. Your source and tests

## Boundaries

- Provider tasks: only modify `src/providers/<id>/**`, `tests/providers/<id>.test.mjs`, and `docs/research/providers/<id>-fix.md`.
- Core task: only modify `src/types.ts`, `src/util.ts`, `src/orchestrator.ts`, `src/registry.ts`, `src/index.ts`, `tests/core.test.mjs`, and `docs/research/core-remediation.md`.
- Do not modify other providers, package.json, lockfile, or shared docs.
- Do not commit, push, install packages, restart services, or spawn subagents.

## Required behavior

- Preserve existing passing tests.
- Add a regression test that fails on the old behavior and passes after the fix.
- Do not fabricate evidence to satisfy a test.
- Keep zero runtime dependencies.
- Any date must be a valid calendar date; invalid input is omitted or diagnosed, never normalized into a different date.
- Any citation offset must satisfy `content.slice(start,end) === quote`.
- Any `content` must have at least one valid citation.
- Author is not owner/publisher unless the upstream explicitly identifies the author.

## Acceptance

```bash
cd /Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core
npm run build
node --test tests/providers/<id>.test.mjs   # or tests/core.test.mjs
npm run typecheck
```

For core changes also run `npm test`.

## Stop conditions

- Same failure twice: stop and report.
- Need a shared contract change outside your scope: report it; do not edit it.
- Live API unavailable: mark UNVER, keep local fixture verification.

## Report

Return JSON: `id`, `status`, `files`, `tests`, `regression`, `risks`, `needsLeadDecision`.
