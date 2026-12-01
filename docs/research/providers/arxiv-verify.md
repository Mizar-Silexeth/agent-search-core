# arXiv provider independent verification

Verified: 2026-12-01T00:22:02Z  
Runtime: Node v24.20.0, npm 11.19.0, Darwin 27.2.0 arm64  
Verdict: **FAIL**

## Summary

The provider builds, typechecks, passes all 11 supplied tests, and succeeds against the live arXiv endpoint in this runtime. The normal path, empty-result handling, abort/timeout/error isolation, stable IDs, evidence fields, dependency gate, and most boundary handling are present.

However, the date validator is not strict: `normalizeDate()` delegates to `Date.parse()`, which normalizes impossible calendar dates instead of rejecting them. This violates the explicit check against fabricated dates and leaves a malformed/boundary test gap.

The implementation report's earlier live `fetch failed` result was not reproduced. Both the built provider and a direct `curl` request returned the expected `2107.07567` anchor.

## Checks

1. **Normal path is actually exercised — PASS.** `tests/providers/arxiv.test.mjs:62-109` starts a real local HTTP server, asserts the outgoing query parameters, parses the returned Atom, and checks the resulting evidence fields. It is not an object-shape-only test.
2. **Empty result is valid — PASS.** `tests/providers/arxiv.test.mjs:111-122` verifies an empty feed returns `items: []` plus an `arxiv_empty` info diagnostic with `totalResults: 0`.
3. **Timeout/abort/error is isolated — PASS.** Tests at `tests/providers/arxiv.test.mjs:124-174` cover pre-abort, timeout, HTTP 503, and malformed XML as diagnostics with no partial items. An additional active-abort probe returned `arxiv_aborted` in 29 ms.
4. **Malformed/boundary format is covered — FAIL.** Malformed XML, DTD rejection, response-size limits, namespace prefixes, CDATA, entities, old-style IDs, request spacing, and queued cancellation are covered. But invalid calendar dates are not rejected; see F1.
5. **Stable IDs and required evidence fields are present — PASS.** The anchor test checks `id`, `provider`, `kind`, `title`, `url`, `snippet`, `score`, `citations`, and metadata. `canonicalArxivId()` strips versions, and an independent probe confirmed v1 and v9 produce the same canonical ID.
6. **No fabricated citations/dates/authors — FAIL.** Citations quote the parsed abstract, missing authors are omitted, and invalid non-date strings are omitted. However, impossible dates are silently changed into different valid dates, which is fabricated normalization.
7. **No forbidden dependency or license — PASS.** `src/providers/arxiv/` imports only local project modules. `package.json` has no runtime dependencies; lockfile dev dependencies are MIT/Apache-2.0. No BlueOak or other disallowed runtime dependency is present.
8. **No writes outside assigned scope — PASS with generated-output caveat.** No provider source or shared source file was edited. The only authored file is this report. The explicitly requested `npm run build` regenerated `dist/` build output.

## Failures

### F1 — Impossible dates are normalized rather than rejected

`src/providers/arxiv/atom.ts:332-336` uses `Date.parse(value)` and emits `toISOString()` whenever parsing succeeds. JavaScript accepts some impossible calendar values and rolls them forward.

Observed probe:

```text
2021-02-30T00:00:00Z => 2021-03-02T00:00:00.000Z
2021-13-01T00:00:00Z => undefined
2021-01-01T25:00:00Z => undefined
2021-01-01               => 2021-01-01T00:00:00.000Z
```

The first result changes the source date. The last result adds a midnight time to a date-only value even though Atom `published`/`updated` are date-time fields. The existing boundary test only uses `not-a-date` (`tests/providers/arxiv.test.mjs:187-211`), so it does not catch this.

Required follow-up: validate RFC3339 date-time syntax and calendar validity before normalization, or at minimum reject rolled-over dates and date-only inputs if the provider contract requires strict Atom date-times. Add regression cases for `2021-02-30T00:00:00Z` and date-only input.

## Command evidence

### Build

```text
$ npm run build
> agent-search-core@0.0.0 build
> tsc -p tsconfig.json
```

Exit 0.

### Provider tests

```text
$ node --test tests/providers/arxiv.test.mjs
✔ happy path parses the Beyond Goldfish Memory anchor and required evidence fields
✔ empty Atom feed is valid and returns an informative diagnostic
✔ pre-aborted signal prevents any network request
✔ upstream timeout is isolated as a diagnostic
✔ upstream HTTP errors are isolated and marked retryable when appropriate
✔ malformed XML returns a parse diagnostic instead of partial evidence
✔ response byte cap aborts oversized bodies
✔ Atom boundary format handles prefixes, CDATA, entities, and old identifiers
✔ DTD declarations are rejected
✔ conservative request interval serializes concurrent searches
✔ an aborted queued request does not let a later request overlap the active one
ℹ tests 11
ℹ pass 11
ℹ fail 0
```

Exit 0.

### Typecheck

```text
$ npm run typecheck
> agent-search-core@0.0.0 typecheck
> tsc -p tsconfig.json --noEmit
```

Exit 0.

### Built provider live request

Command shape:

```text
node --input-type=module -e 'import { createArxivProvider } from "./dist/src/providers/arxiv/index.js"; ... provider.search({text:"Beyond Goldfish Memory",limit:1,filters:{includeContent:true}}, ...)'
```

Observed:

```json
{
  "elapsedMs": 3743,
  "diagnostic": "arxiv_search_ok",
  "totalResults": 1,
  "id": "884856a149a73aeba82cd004",
  "arxivId": "2107.07567",
  "title": "Beyond Goldfish Memory: Long-Term Open-Domain Conversation",
  "url": "https://arxiv.org/abs/2107.07567v1",
  "publishedAt": "2021-07-15T19:01:08.000Z",
  "author": "Jing Xu, Arthur Szlam, Jason Weston",
  "categories": ["cs.CL", "cs.AI"],
  "pdfUrl": "https://arxiv.org/pdf/2107.07567v1"
}
```

This contradicts the implementation report's earlier live failure; the failure was not reproducible in this run.

### Direct official endpoint

```text
curl --fail --silent --show-error --max-time 60 --get \
  https://export.arxiv.org/api/query \
  --data-urlencode 'search_query=all:"Beyond Goldfish Memory"' \
  --data-urlencode 'start=0' \
  --data-urlencode 'max_results=1'
```

Observed entry:

```json
{
  "entryId": "http://arxiv.org/abs/2107.07567v1",
  "title": "Beyond Goldfish Memory: Long-Term Open-Domain Conversation",
  "published": "2021-07-15T19:01:08Z",
  "updated": "2021-07-15T19:01:08Z",
  "authors": ["Jing Xu", "Arthur Szlam", "Jason Weston"],
  "categories": ["cs.CL", "cs.AI"],
  "absLink": "https://arxiv.org/abs/2107.07567v1",
  "pdfLink": "https://arxiv.org/pdf/2107.07567v1"
}
```

### Focused evidence probe

```json
{
  "probe": "PASS",
  "stableAcrossVersions": true,
  "invalidDateOmitted": true,
  "missingAuthorsOmitted": true,
  "citationQuote": "Source abstract only."
}
```

### Active abort probe

```json
{
  "probe": "PASS",
  "code": "arxiv_aborted",
  "elapsedMs": 29
}
```

## Final assessment

The implementation is close and the supplied automated suite is green, but it does not fully satisfy the requested verification bar because malformed calendar dates can become fabricated normalized dates. Verdict: **FAIL** pending strict date validation and regression coverage.
