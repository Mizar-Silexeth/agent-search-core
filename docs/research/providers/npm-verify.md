# npm provider independent verification

- Verdict: **FAIL**
- Verified at: `2026-12-01T00:06:35Z`
- Reviewer role: independent verifier; not the implementation author.
- Scope: read-only review of the npm provider, its tests, contracts, dependency metadata, and research note. The only file written by the reviewer is this report.

## Command evidence

Commands were run from `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core`.

### `npm run build`

Exit code: **2**

```text
> agent-search-core@0.0.1 build
> tsc -p tsconfig.json

src/providers/knowledge/chunk.ts(214,45): error TS2304: Cannot find name 'foldTerm'.
src/providers/knowledge/chunk.ts(216,27): error TS2304: Cannot find name 'foldTerm'.
[exit code: 2]
```

This differs from the implementation report's Arxiv failure, but it is still an unrelated provider blocking the full build. TypeScript emitted `dist/` before exiting; the npm `dist` files were newer than their source files and matched the reviewed source, so the subsequent npm test run used freshly emitted npm code.

### `node --test tests/providers/npm.test.mjs`

Exit code: **0**

```text
✔ npm provider searches and normalizes the fixture anchor
✔ npm provider returns an informational diagnostic for empty results
✔ npm provider enforces its explicit timeout
✔ npm provider honors the caller abort signal
✔ npm provider reports upstream HTTP errors
✔ npm provider reports invalid JSON
✔ npm provider rejects a malformed response schema
✔ npm provider skips malformed items without dropping valid items
✔ npm provider caps response size before parsing
✔ npm provider applies date filters and ignores invalid dates
✔ npm provider does not issue a request for an empty query
✔ npm provider clamps the registry size parameter to 250
✔ npm provider combines until and maxAgeDays filters
✔ npm provider reports that README content is unavailable when requested
ℹ tests 14
ℹ suites 0
ℹ pass 14
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
[exit code: 0]
```

### `npm run typecheck`

Exit code: **2**

```text
> agent-search-core@0.0.1 typecheck
> tsc -p tsconfig.json --noEmit

src/providers/security/index.ts(97,5): error TS2412: Type 'string | undefined' is not assignable to type 'string' with 'exactOptionalPropertyTypes: true'.
src/providers/security/index.ts(98,5): error TS2412: Type 'string | undefined' is not assignable to type 'string' with 'exactOptionalPropertyTypes: true'.
src/providers/security/index.ts(99,5): error TS2412: Type 'string | undefined' is not assignable to type 'string' with 'exactOptionalPropertyTypes: true'.
src/providers/security/index.ts(490,11): error TS4104: The type 'readonly NormalizedAdvisory[]' is 'readonly' and cannot be assigned to the mutable type 'NormalizedAdvisory[]'.
[exit code: 2]
```

### npm-only strict TypeScript check

Exit code: **0**

```bash
./node_modules/.bin/tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck src/providers/npm/index.ts src/providers/npm/client.ts src/providers/npm/normalize.ts
```

No diagnostics were emitted.

### Live registry check

A direct read-only request to `https://registry.npmjs.org/-/v1/search?text=dsh-client-ui-task-board&size=5` returned HTTP 200 and found the fixture anchor.

Relevant live package fields:

```json
{
  "name": "@linxin666/dsh-client-ui-task-board",
  "version": "0.4.22",
  "date": "2026-11-24T09:18:49.030Z",
  "publisher": {
    "email": "linxin@linux.do",
    "username": "linxin666"
  },
  "authorFieldPresent": false
}
```

The live package object keys were `name`, `keywords`, `version`, `description`, `sanitized_name`, `publisher`, `maintainers`, `license`, `date`, and `links`; there was no `author` field.

A live call through the built provider also returned the anchor with no diagnostics. It set `author` to `linxin666`, copied from `publisher.username`.

## Eight-point audit

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Normal path is actually exercised, not just object shape | **PASS** | `npm.test.mjs:63-122` starts a local HTTP server, calls `provider.search()`, verifies the outbound path/query, and asserts normalized evidence. The independent live provider call also returned the anchor. |
| 2 | Empty result is valid | **PASS** | `npm.test.mjs:124-137` asserts empty `items` plus an informational `npm_empty_results` diagnostic. |
| 3 | Timeout/abort/error is isolated | **PASS** | `npm.test.mjs:139-212` covers timeout, caller abort, HTTP 503, invalid JSON, and malformed response schema. Each returns empty items and a provider diagnostic rather than rejecting. The fetch-rejection/network-error branch is not directly tested, but the isolation pattern is present. |
| 4 | Malformed/boundary format is covered | **PASS** | Tests cover malformed items, invalid dates, empty query, response-size cap, size clamp to 250, and combined date filters. |
| 5 | Stable ids and required evidence fields are present | **PASS** | `normalize.ts:105-117` emits `id`, `provider`, `kind`, `title`, `url`, `snippet`, `score`, `citations`, and `metadata`; `id` uses `stableId('npm', 'package:<name>')`. `npm.test.mjs:92-120` asserts these fields and the exact stable id. |
| 6 | No fabricated citations/dates/authors | **FAIL** | Citations are empty when no content exists, and `publishedAt` comes from the upstream `date`. However, `normalize.ts:113` sets `author` from `publisher.username`. The live npm search package has no `author` field, so this mislabels publisher as author. `npm.test.mjs:99` currently enshrines that behavior. |
| 7 | No forbidden dependency or license | **PASS** | The npm provider imports only local contract/util modules and Node/native APIs. `package.json` has no runtime dependencies; `package-lock.json` lists only MIT/Apache-2.0 development dependencies. ISC prior art is documented but not depended on or copied. |
| 8 | No writes outside assigned scope | **PASS with caveat** | The reviewer did not edit provider code, tests, shared source, or configuration, and wrote only this report. The explicitly requested `npm run build` regenerated `dist/` as a command side effect despite exiting 2; if generated `dist/` is treated as outside the literal write scope, that strict interpretation is not met. |

## Failures

1. **Full build fails** in `src/providers/knowledge/chunk.ts:214` and `:216` with `TS2304: Cannot find name 'foldTerm'`.
2. **Full typecheck fails** in `src/providers/security/index.ts:97-99` with `TS2412` under `exactOptionalPropertyTypes`, and at line 490 with `TS4104` for a readonly-to-mutable assignment.
3. **Publisher is emitted as author without an upstream author field.** `src/providers/npm/normalize.ts:113` copies `publisher.username` into `SearchEvidence.author`; the live registry response for the anchor has no `author` key. This violates the no-fabricated-authors check and should be changed to keep publisher only in `metadata.publisher` unless a real author field is available.
4. **Scope caveat:** the required build command emitted `dist/` even though it failed. No source or shared file was edited by the reviewer.

## Conclusion

The npm provider's own implementation and 14 tests are healthy, the isolated strict typecheck passes, and the live fixture anchor is reachable. The line is still **FAIL** for acceptance because the required repository-wide build and typecheck commands fail, and because the provider mislabels npm publisher as evidence author.
