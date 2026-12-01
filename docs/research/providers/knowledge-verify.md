# Knowledge provider independent verification

- Verdict: **PASS**
- Verified at: `2026-12-01T00:17:32Z`
- Reviewer role: independent verifier; not the implementation author.
- Scope: read-only review of the knowledge provider, its tests, contracts, dependency metadata, and research note. The only project file authored by the reviewer is this report. The explicitly requested build regenerated `dist/` as its normal command side effect; no provider source, test, configuration, or shared source file was edited.
- Runtime probed directly: Node `v24.20.0`, SQLite `3.53.4`; an in-memory FTS5 table matched the `rollback` fixture.

## Command evidence

Working directory: `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core`

| Command | Exit | Observed result |
|---|---:|---|
| `npm run build` | 0 | TypeScript build completed with no diagnostics. |
| `node --test tests/providers/knowledge.test.mjs` | 0 | 12 tests, 12 pass, 0 fail, 0 skipped. |
| `npm run typecheck` | 0 | TypeScript no-emit check completed with no diagnostics. |
| `npm ls --omit=dev --depth=0` | 0 | No runtime dependencies. |
| Direct `node:sqlite` probe | 0 | `{"sqliteVersion":"3.53.4","matches":1}` after creating an FTS5 table and querying `rollback`. |

The knowledge test output included all required areas: the `## Rollback` anchor, forced memory fallback, JSON/text/malformed JSON, CJK and diacritic matching, empty/unmatched queries, symlink escape rejection, abort behavior, size limits, citation offsets, stable IDs, fenced-code headings, and long-section part locators.

An additional inline Node probe run against the freshly built `dist/` independently exercised the provider and orchestrator. Its summarized output was:

```json
{
  "verdict": "PASS",
  "checks": [
    "normal path, required fields, stable id, verbatim citation, no fabricated date/author, read-only fixture",
    "empty, unmatched, and overlong query results are valid diagnostics",
    "malformed JSON is bounded text and citation remains verbatim",
    "symlink escape is not read",
    "mid-flight abort rejects with AbortError",
    "abort is isolated by orchestrator; another provider still returns",
    "configuration error is returned as diagnostic, not thrown"
  ]
}
```

## Eight-point audit

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Normal path is actually exercised, not just object shape | **PASS** | `tests/providers/knowledge.test.mjs:48-103` creates a real temporary Markdown file, calls `provider.search()`, and asserts the returned heading, line range, citation, score, engine, and stable ID. The independent probe also performed a real search and verified the citation against the normalized source slice. |
| 2 | Empty result is valid | **PASS** | `tests/providers/knowledge.test.mjs:168-181` covers empty and unmatched queries. The independent probe additionally covered an overlong query. Each returns `items: []` with a provider diagnostic rather than throwing. |
| 3 | Timeout/abort/error is isolated | **PASS** | This is a local-only provider, so the network-timeout requirement is not applicable. `tests/providers/knowledge.test.mjs:203-214` covers pre-aborted search; the independent probe aborted after search began and observed `AbortError`. `src/orchestrator.ts:36-55` converts a rejected provider into `provider_failed` while preserving another provider's result. Configuration errors are returned as `knowledge_invalid_config` at `src/providers/knowledge/index.ts:48-62`; explicit SQLite unavailability is returned as `knowledge_sqlite_unavailable` at `:148-160`. |
| 4 | Malformed/boundary format is covered | **PASS** | Tests cover malformed JSON, CRLF input, CJK, diacritics, C# headings, fenced code, long-section splitting, file-size limits, missing roots, and `includeContent=false` (`tests/providers/knowledge.test.mjs:48-312`). The independent probe rechecked malformed JSON and the 2,000-character query boundary. |
| 5 | Stable IDs and required evidence fields are present | **PASS** | `src/providers/knowledge/index.ts:303-329` emits `id`, `provider`, `kind`, `title`, `url`, `snippet`, `score`, `citations`, and `metadata`. IDs use `stableId('knowledge', locator)` through `src/util.ts:9-10`. Tests assert the exact ID formula, repeatability, and unique part IDs at `tests/providers/knowledge.test.mjs:81`, `:102`, and `:262`. The independent probe asserted every required field and a 24-hex stable ID. |
| 6 | No fabricated citations/dates/authors | **PASS** | Citation quotes are exact slices of normalized source text (`src/providers/knowledge/index.ts:296-317`, `src/providers/knowledge/chunk.ts:215-263`). Tests verify source slices and offsets. The provider never sets `publishedAt` or `author`; the independent probe confirmed both fields are absent. |
| 7 | No forbidden dependency or license | **PASS** | `package.json` has no runtime dependencies. `package-lock.json` lists only development dependencies: `@types/node` and `undici-types` are MIT; TypeScript is Apache-2.0. Knowledge imports only Node built-ins and local modules. SQLite is used through Node's standard `node:sqlite`; no third-party source is copied. |
| 8 | No writes outside assigned scope | **PASS with command-side-effect note** | The reviewer wrote only this report. Verification used temporary local fixtures. The required `npm run build` regenerated `dist/`; no provider code, tests, configuration, or shared source file was edited. |

## Failures

None blocking.

## Residual risks and non-blocking observations

1. **Parent-directory replacement race remains.** Static symlink escapes are skipped and final-file opens use `O_NOFOLLOW` where available (`src/providers/knowledge/scan.ts:161-163`, `:205-233`). However, containment is checked before opening, so an attacker able to replace a parent directory concurrently could still redirect a later `readdir`/`open`. This matches the implementation report's stated residual risk. If “never read outside configured roots” is intended to include active adversarial filesystem mutation, this should be hardened before treating the guarantee as absolute.
2. **Memory ranking is approximate.** `src/providers/knowledge/engines.ts:101` calls `tokenize()`, which deduplicates terms (`src/providers/knowledge/chunk.ts:33-35`). Therefore term frequency and repeated-heading boosts are not represented in the memory index, so its ranking can differ from SQLite FTS5. The required prefix-AND matching, heading anchor, stable IDs, and verbatim citations are unaffected.
3. **Per-search in-memory index rebuild is bounded but not cached.** The configured file/byte/chunk limits bound work, but very large corpora may benefit from a persistent cache later.

## Conclusion

The knowledge provider meets the requested line brief and all eight verification checks. The required build, 12-test suite, and typecheck all pass freshly. The line is **PASS**, with the parent-directory race and approximate memory ranking recorded as non-blocking residual risks.
