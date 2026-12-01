# Security provider independent verification

- **Verdict: FAIL**
- Reviewer: independent verifier, not the implementation author
- Verification time: 2026-12-01 UTC
- Runtime: Node `v24.20.0`, npm `11.19.0`
- Scope reviewed: architecture contract, core types, all files under `src/providers/security/`, provider tests, and the implementation research note.

The required build, provider tests, typecheck, and a retried live CVE lookup all succeeded. However, three contract/evidence issues were reproduced independently. The test suite does not catch them, so the implementation report's `PASS` should not be accepted as-is.

## Required command evidence

Commands were run from `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core`.

```text
$ npm run build
> agent-search-core@0.0.1 build
> tsc -p tsconfig.json
[exit code: 0]

$ node --test tests/providers/security.test.mjs
tests 14
pass 14
fail 0
cancelled 0
skipped 0
todo 0
duration_ms 350.688459
[exit code: 0]

$ npm run typecheck
> agent-search-core@0.0.1 typecheck
> tsc -p tsconfig.json --noEmit
[exit code: 0]
```

The build was run before the tests because the tests import `dist/src/providers/security/index.js`.

## Independent execution evidence

### Normal path, not just object shape

An inline Node probe started local HTTP servers and called the built provider through its public `search()` method. It verified:

- exact CVE lookup made both KEV and NVD HTTP requests;
- KEV and NVD records merged into one item;
- `knownExploited` was `true`;
- severity was `critical` with score `10`;
- sources were `["cisa-kev", "nvd"]`;
- citations contained the exact KEV and NVD description strings from the fixtures;
- duplicate NVD references were merged and invalid `ftp://` references were removed;
- malformed KEV records were skipped with a diagnostic;
- catalog search by vendor/product returned the same stable evidence ID as exact lookup.

Probe summary:

```json
{
  "verdict": "PASS",
  "normalSummary": {
    "items": 1,
    "id": "c870fee9356edb9788b0d0a4",
    "knownExploited": true,
    "severity": "critical",
    "sources": ["cisa-kev", "nvd"],
    "citations": [
      "CISA KEV CVE-2024-3400 shortDescription",
      "NVD CVE API CVE-2024-3400 descriptions"
    ]
  }
}
```

The same probe independently confirmed valid empty results, partial source failure isolation in both directions, timeout enforcement, mid-flight caller abort, malformed JSON handling, malformed top-level response handling, and CVSS v2/date boundary behavior.

### Live verification

The first live provider call returned retryable `network_error` diagnostics for both sources. A retry succeeded:

```json
{
  "items": 1,
  "cveId": "CVE-2024-3400",
  "knownExploited": true,
  "severity": "critical",
  "sources": ["cisa-kev", "nvd"],
  "diagnostics": []
}
```

A separate direct fetch of both upstream endpoints returned HTTP 200 and confirmed the implementation report's live metadata:

```json
{
  "cisa": {
    "status": 200,
    "catalogVersion": "2026.11.30",
    "dateReleased": "2026-11-30T19:44:39.2733Z",
    "count": 1810
  },
  "nvd": {
    "status": 200,
    "id": "CVE-2024-3400",
    "lastModified": "2026-06-17T07:44:11.533",
    "vulnStatus": "Analyzed"
  }
}
```

## Checklist

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Normal path actually exercised | PASS | Local HTTP probes exercised both exact lookup and catalog search; live lookup also succeeded on retry. |
| 2 | Empty result is valid | PASS | Empty catalog returned `items: []` with an `info` / `no_matches` diagnostic. |
| 3 | Timeout/abort/error isolated | PASS | Timeout, pre-abort, mid-flight abort, HTTP 429/503, malformed JSON, and partial source failures all returned diagnostics without rejecting. |
| 4 | Malformed/boundary format covered | **FAIL** | Existing tests cover several boundaries, but invalid datetime rollover is not handled correctly; see Failure 2. |
| 5 | Stable IDs and required evidence fields | PASS | Stable ID is derived from `security` + `cve:<CVE-ID>` and remains identical across KEV-only and merged paths; required fields are present. |
| 6 | No fabricated citations/dates/authors | **FAIL** | Normal-path citation quotes are verbatim and `author` is omitted, but invalid dates can be shifted into fabricated valid dates and KEV `dateAdded` is emitted as `publishedAt`; see Failures 2 and 3. |
| 7 | No forbidden dependency or license | PASS | No runtime dependencies; dev dependencies are MIT/Apache-2.0; CISA KEV is CC0-1.0; go-kev prior art is MIT; NVD documentation exposes no SPDX identifier, but no NVD code or page text is copied. |
| 8 | No writes outside assigned scope | PASS with note | No provider or shared source file was edited. The explicitly requested build regenerated `dist/**`; the only manually authored file is this report. |

## Failures

### 1. `includeContent` can produce content with zero citations

The architecture contract says: “有正文时必须给 citations；没有把握的引用不要编造。” (`docs/01-架构与契约.md:43`)

`toEvidence()` always adds `content` when `includeContent` is true, but `buildCitations()` returns an empty array when neither KEV nor NVD supplied a description.

Relevant code:

- `src/providers/security/index.ts:319-337` builds citations only from descriptions.
- `src/providers/security/index.ts:403-425` adds `content` independently of whether citations exist.

Independent reproduction with an NVD record containing `descriptions: []` and `includeContent: true`:

```json
{
  "contentPresent": true,
  "citations": [],
  "diagnostics": []
}
```

This violates the frozen evidence contract. The provider should either omit `content` when no verbatim citation is available or obtain a valid verbatim citation from another source field.

### 2. Invalid datetime values can roll over into different valid dates

`normalizeDate()` validates date-only strings calendar-wise, but datetime strings are passed directly to `Date.parse()`. JavaScript accepts some impossible dates and rolls them forward.

Relevant code: `src/providers/security/parse.ts:57-80`.

Independent probe:

```text
normalizeDate("2024-02-30T12:00:00")
=> "2024-03-01T12:00:00.000Z"
```

The source date `2024-02-30` does not exist. Emitting `2024-03-01` creates a date that was never present in the upstream evidence. This is exactly the kind of boundary case the malformed/boundary requirement is meant to prevent.

The parser should validate datetime calendar components before accepting the `Date.parse()` result, or otherwise reject values whose parsed components do not match the input.

### 3. KEV `dateAdded` is mislabeled as `publishedAt`

For KEV-only records, the parser sets both `publishedAt` and `dateAdded` from CISA's `dateAdded` field.

Relevant code: `src/providers/security/parse.ts:310-323`, especially line 320.

Independent provider probe with a KEV-only fixture:

```json
{
  "publishedAt": "2024-04-12T00:00:00.000Z",
  "metadataDates": {
    "publishedAt": "2024-04-12T00:00:00.000Z",
    "dateAdded": "2024-04-12T00:00:00.000Z",
    "dueDate": "2024-04-19T00:00:00.000Z"
  },
  "sources": ["cisa-kev"]
}
```

The official CISA KEV schema defines `dateAdded` as “The date the vulnerability was added to the catalog,” not the vulnerability's publication date. Source: <https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities_schema.json>.

For KEV-only evidence, `publishedAt` should be omitted unless an actual publication timestamp is available. Date filtering can continue to use `metadata.dates.dateAdded` as its fallback, which the code already supports.

## Dependency and license audit

- `src/providers/security/` imports only core types, the shared `stableId` utility, and its own modules; `http.ts` uses Node's global `fetch`, `AbortController`, `TextDecoder`, and `Buffer`.
- `npm ls --omit=dev --depth=0` exited 0 with an empty dependency tree.
- `package-lock.json` lists only `@types/node` (MIT), `typescript` (Apache-2.0), and `undici-types` (MIT), all development dependencies.
- CISA KEV license was independently fetched and states CC0 1.0: <https://www.cisa.gov/sites/default/files/licenses/kev/license.txt>.
- go-kev `LICENSE` was independently fetched through a mirror and states MIT, copyright 2021 vulsio: <https://cdn.jsdelivr.net/gh/vulsio/go-kev@master/LICENSE>.
- NVD API documentation did not expose an SPDX identifier in the retrieved page. The provider does not copy NVD code or page text; it consumes documented JSON at runtime. This remains a documented `UNVER`, not a forbidden runtime dependency.

## Conclusion

The provider's main data path is real and works: build, typecheck, all 14 tests, independent local probes, and the retried live lookup passed. Nevertheless, the implementation is **not acceptable as PASS** because it can emit content without citations, can turn an impossible datetime into a different valid date, and conflates CISA catalog-addition date with publication date. These are evidence-integrity issues, not cosmetic concerns.
