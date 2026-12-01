# Provider line task contract v1

## Role

You are the owner of one provider line in `agent-search-core`. Implement a real, testable provider, not a design document.

## Read first

1. `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/docs/state/STATE.md`
2. `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/docs/01-架构与契约.md`
3. `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/types.ts`
4. `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/docs/research/prior-art.md`

## Hard boundaries

- Only write inside your assigned `src/providers/<id>/` directory.
- Only write your test `tests/providers/<id>.test.mjs`.
- Only write your research note `docs/research/providers/<id>.md`.
- Do not modify `src/types.ts`, `src/orchestrator.ts`, other providers, package.json, or shared docs.
- Do not commit, push, install global packages, restart services, or touch DSH profiles.
- No AGPL/GPL/custom-licensed code may be copied into the project.
- No Exa/Tavily hosted API dependency. SearXNG is not a valid core dependency.
- Prefer Node standard library. Any dependency must be MIT/Apache-2.0/BSD and documented before use.

## Prior-art gate

Before coding, inspect at least 3 relevant repositories or official APIs. Record for each: repo URL, license, maintenance, exact source file/function or endpoint, copy/adapt/depend/reimplement decision, risks. If you cannot verify, write UNVER and do not guess.

## Implementation requirements

- Export a named `create<Provider>Provider` factory and a default provider id constant from `src/providers/<id>/index.ts`.
- Implement `SearchProvider` from `src/types.ts`.
- Network calls must honor `AbortSignal`, have explicit timeouts, and cap response size.
- Empty results are valid and must return `items: []` plus useful diagnostics.
- Failures must be isolated and reported through `ProviderDiagnostic` or `ProviderError`.
- Evidence ids must be stable via `stableId(provider, locator)`.
- Do not fabricate citations, dates, authors, or metadata.

## Tests

Write `tests/providers/<id>.test.mjs` using `node:test`. Cover:

1. happy path with a local mock HTTP server or deterministic fixture;
2. empty result;
3. timeout/abort or upstream error;
4. format boundary / malformed response;
5. stable id and required evidence fields.

Tests must import from `dist/src/providers/<id>/index.js` after build. Do not use live external APIs in tests.

## Acceptance commands

```bash
cd /Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core
npm run build
node --test tests/providers/<id>.test.mjs
npm run typecheck
```

All must exit 0. A test that only checks object shape but never exercises parsing/filtering is not acceptable.

## Stop conditions

- Same failure twice: stop and report what was tried.
- Contract missing a required field: do not change shared contracts; report the gap.
- Live API requires credentials you do not have: implement against documented schema with fixtures and mark live verification UNVER.

## Report format

Return JSON with:

- `id`
- `status`: PASS / FAIL / UNVER
- `files`: array of written paths
- `tests`: exact command and summary
- `priorArt`: array of candidates and decisions
- `liveVerification`: PASS / FAIL / UNVER with evidence
- `risks`: array
- `needsLeadDecision`: array
