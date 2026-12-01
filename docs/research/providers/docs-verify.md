# Docs provider independent verification

- Verdict: **PASS** for the fixture-based provider acceptance line.
- Verified at: `2026-12-01T00:14:10Z` (UTC).
- Verifier scope: read-only inspection of provider code, contracts, tests, dependency metadata, and prior-art report; the only authored file is this report.
- Live third-party documentation hosts: **UNVER**. No external documentation API or host was contacted; all runtime tests used deterministic local `127.0.0.1` mock servers.

## Checks

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Normal path is exercised, not only object shape | PASS | `tests/providers/docs.test.mjs` calls `provider.search()` against a local sitemap containing `/guide/install` and `/api/config`; query `install` returns the install evidence and does not fetch the page when content is disabled. A second test enables content fetching and verifies extraction from the install page. |
| 2 | Empty result is valid | PASS | The no-match test asserts `items === []` and a `docs_no_matches` diagnostic. |
| 3 | Timeout, abort, and errors are isolated | PASS | Tests cover sitemap timeout, external `AbortSignal`, malformed XML, oversize response, HTTP 503, and out-of-scope redirect. Each returns a `ProviderResult` with diagnostics instead of rejecting or hanging. |
| 4 | Malformed and boundary formats are covered | PASS | Tests cover unsupported/malformed XML, sitemap indexes, XML namespaces, CDATA, entity decoding, URL canonicalization, scope filtering, response-byte cap, and redirect scope. |
| 5 | Stable IDs and required evidence fields are present | PASS | Tests assert `stableId('docs', url)` across repeated searches and assert presence of `id`, `provider`, `kind`, `title`, `url`, `snippet`, `score`, `citations`, and `metadata`. `buildEvidence()` supplies these fields on both content and sitemap-only paths. |
| 6 | No fabricated citations, dates, or authors | PASS | Citations are emitted only when extracted content exists; quote/start/end are taken from the same normalized content string and tested by slice equality. `lastmod` is copied from sitemap input. The provider does not assign `publishedAt` or `author`. |
| 7 | No forbidden dependency or license | PASS | Provider imports are limited to project-local modules and Node-standard/platform APIs. `package.json` and `package-lock.json` contain only dev dependencies (`@types/node` MIT, TypeScript Apache-2.0, `undici-types` MIT); there is no runtime dependency and no AGPL/GPL or Exa/Tavily/SearXNG runtime dependency. |
| 8 | No writes outside assigned scope | PASS for source/test behavior | Docs provider source and its test contain no filesystem-write, process-spawn, or shell-execution APIs. The verifier authored only `docs/research/providers/docs-verify.md`. `npm run build` regenerated `dist/` because that command was explicitly required. |

## Fresh command evidence

Working directory: `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core`

```text
$ node --version
v24.20.0

$ npm --version
11.19.0

$ npm run build
> agent-search-core@0.0.1 build
> tsc -p tsconfig.json
exit 0

$ node --test tests/providers/docs.test.mjs
✔ docs provider filters a root sitemap by query and returns stable evidence
✔ docs provider optionally fetches and extracts readable text with verbatim citations
✔ docs provider follows sitemap indexes, decodes XML, canonicalizes URLs, and enforces scope
✔ docs provider returns an empty result with a useful diagnostic when nothing matches
✔ docs provider reports sitemap timeouts without hanging
✔ docs provider honors an external AbortSignal
✔ docs provider reports malformed sitemap XML as a format error
✔ docs provider caps response bodies before parsing
✔ docs provider isolates upstream HTTP errors
✔ docs provider blocks page redirects outside the configured root
✔ docs provider accepts per-search context configuration and keeps required fields
ℹ tests 11
ℹ suites 0
ℹ pass 11
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 255.370041
exit 0

$ npm run typecheck
> agent-search-core@0.0.1 typecheck
> tsc -p tsconfig.json --noEmit
exit 0
```

## Failures

None within the requested fixture-based acceptance scope.

## Residual limitations

- Behavior against live third-party documentation hosts remains unverified.
- The sitemap/XML and HTML extractors are intentionally narrower than full DOM/readability libraries; highly unusual sitemap or page layouts may require future extension.
- Candidate matching occurs on sitemap URL and derived title before optional page fetching, so body-only query matches are not discovered.
