# GitHub provider independent verification

- Verdict: **FAIL**
- Verified at: `2026-12-01T00:21:08Z`
- Reviewer role: independent verifier; not the implementation author.
- Scope: read-only review of the GitHub provider, its tests, contracts, dependency metadata, and research note. The only file authored by the reviewer is this report.
- Required commands: all three pass in the final fresh run. The verdict is **FAIL** because two evidence-integrity defects remain: repository/code owners are emitted as `author`, and issue text-match citations carry offsets that do not locate their quote in the returned `content`.

## Command evidence

Commands were run from `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core`.

| Command | Exit | Observed result |
|---|---:|---|
| `npm run build` | 0 | `tsc -p tsconfig.json` completed without diagnostics. |
| `node --test tests/providers/github.test.mjs` | 0 | 12 tests, 12 pass, 0 fail, 0 cancelled, 0 skipped. |
| `npm run typecheck` | 0 | `tsc -p tsconfig.json --noEmit` completed without diagnostics. |
| `./node_modules/.bin/tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck src/providers/github/index.ts` | 0 | GitHub-only strict typecheck passed. |
| `npm ls --omit=dev --depth=0` | 0 | Runtime dependency tree is empty. |

Final GitHub test summary:

```text
ℹ tests 12
ℹ suites 0
ℹ pass 12
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
[exit code: 0]
```

An earlier full typecheck overlapped a concurrent edit in `src/providers/site/index.ts` and failed transiently. After that edit settled, fresh `npm run build`, `npm run typecheck`, and GitHub test runs all passed. The final verdict below is based on the fresh runs and the independently reproduced GitHub defects, not on that transient failure.

## Eight-point audit

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Normal path is actually exercised, not just object shape | **PASS** | `tests/providers/github.test.mjs:123-175` starts a local HTTP server, performs real `fetch` calls through the built provider, checks outbound headers/authentication, and asserts normalized repository/issue evidence plus the `sqlite-vec` anchor ranking. |
| 2 | Empty result is valid | **PASS** | `tests/providers/github.test.mjs:177-188` asserts `items: []`, an informational `github_empty_results` diagnostic, and no error-level diagnostic. |
| 3 | Timeout/abort/error is isolated | **PASS** | Tests cover timeout, caller abort, HTTP 503, malformed JSON, and response-size failure. Independent mixed-endpoint probes confirmed a valid issue survives either a repository HTTP 503 or a repository timeout. |
| 4 | Malformed/boundary format is covered | **PASS** | Tests cover malformed JSON, malformed items, oversized bodies, invalid filters, empty/oversized queries, response byte limits, and date derivation from `context.now`. |
| 5 | Stable ids and required evidence fields are present | **PASS** | All normalizers emit `id`, `provider`, `kind`, `title`, `snippet`, `score`, `citations`, and `metadata`. Repeated searches preserve IDs. Minimal repository/issue fixtures without optional fields still satisfy the required shape and omit absent `author`/`publishedAt`. |
| 6 | No fabricated citations/dates/authors | **FAIL** | Repository and code results copy `owner.login` into `author`, although the API object supplies an owner, not an author. Issue body text-match citations use `start: 0` even when the fragment occurs later in `content`, so the supplied offsets do not locate the quote. See F1 and F2. |
| 7 | No forbidden dependency or license | **PASS** | The provider imports only `../../util.js` and `../../types.js`; `util.ts` uses Node's `node:crypto`. `npm ls --omit=dev --depth=0` is empty. `package-lock.json` contains only MIT/Apache-2.0 development dependencies. The project license is MIT. |
| 8 | No writes outside assigned scope | **PASS with command-side-effect note** | The reviewer did not edit provider code, tests, shared source, or configuration, and wrote only this report. The explicitly requested `npm run build` regenerated `dist/` as its defined side effect. Checksums of the reviewed source/test/config/research files were unchanged before and after verification. |

## Failures

### F1 — Repository and code owners are emitted as evidence authors

Locations:

- `src/providers/github/index.ts:532` sets repository `author` from `owner.login`.
- `src/providers/github/index.ts:618` sets code `author` from `repository.owner.login`.
- `tests/providers/github.test.mjs:160` currently enshrines the repository-owner-as-author behavior.

GitHub repository search results provide `owner`, not a single authoritative `author`. Code search results provide repository ownership, not file authorship. Emitting those values as `SearchEvidence.author` mislabels ownership as authorship.

Independent probe against the freshly built provider:

```json
{
  "repositoryAuthorFromOwner": "asg017",
  "codeAuthorFromRepositoryOwner": "asg017",
  "issueAuthorFromUser": "issue-author"
}
```

The issue result is correctly sourced from `user.login`; the repository and code results are not author fields.

Recommended correction: keep these values in explicit metadata such as `owner` / `repositoryOwner`, and omit `author` unless the upstream object actually supplies an author. Add tests that distinguish owner from author.

### F2 — Issue text-match citation offsets do not locate the quote in `content`

Locations:

- `src/providers/github/index.ts:569-570` adds the issue body citation and the text-match citation.
- `src/providers/github/index.ts:649-656` always initializes citation offsets at zero.
- `src/types.ts:17-20` defines `start`/`end` as offsets in normalized content.
- `tests/providers/github.test.mjs:167` checks the quote text but not whether the offsets select that quote from `content`.

Independent probe with:

```text
content:  The index returns incomplete results for sqlite-vec.
fragment: incomplete results for sqlite-vec
```

produced:

```json
{
  "quote": "incomplete results for sqlite-vec",
  "start": 0,
  "end": 33,
  "contentSlice": "The index returns incomplete resu",
  "offsetMatchesQuote": false,
  "actualFragmentIndex": 18
}
```

The quote is real upstream text, but the supplied range is false. This violates the citation contract and can cause downstream highlighters or evidence viewers to point at the wrong text.

Recommended correction: when the fragment is found in the issue body, compute its actual start offset and derive `end` from the quote length; otherwise omit offsets and retain only the verbatim quote plus locator. Add a regression assertion that `content.slice(start, end) === quote` for every citation that supplies offsets.

## Independent behavior evidence

Additional local mock probes confirmed:

```json
{
  "mixedErrorItems": 1,
  "mixedErrorDiagnostics": ["github_code_search_skipped", "github_http_503"],
  "minimalItems": [
    {
      "resourceType": "repository",
      "authorPresent": false,
      "publishedAtPresent": false,
      "citations": 0
    },
    {
      "resourceType": "issue",
      "authorPresent": false,
      "publishedAtPresent": false,
      "citations": 0
    }
  ],
  "timeoutMixedItems": 1,
  "timeoutMixedDiagnostics": ["github_code_search_skipped", "github_timeout"]
}
```

This confirms endpoint failure isolation, valid empty/minimal evidence behavior, and omission of absent optional fields.

## Documentation and prior-art checks

- The official [GitHub Search REST documentation](https://docs.github.com/en/rest/search/search) currently labels API version `2026-03-10` as latest, matching the provider header.
- The same documentation confirms the three search endpoints, 10 req/min unauthenticated search limit, 30 req/min authenticated non-code search limit, 10 req/min code-search limit, `incomplete_results`, and the `application/vnd.github.text-match+json` media type.
- The documented prior-art star counts and licenses for `github/github-mcp-server`, `google/go-github`, and `octokit/rest.js` matched the public repository pages reviewed.
- The documented latest commit dates for `github/github-mcp-server` (`2026-11-27`, `1a3b6a7`) and `google/go-github` (`2026-11-30`, `5175b68`) matched their public commit-history pages. The Octokit latest commit date remains `UNVER`, as the research note already states.

## Live verification

`UNVER`: no real GitHub token was used and no live provider search was treated as acceptance evidence. Local mock HTTP tests exercise the provider's real network path, but deployment-specific token permissions, account rate limits, and live GitHub ranking remain unverified.

## Conclusion

The GitHub provider's runtime path, tests, build, typecheck, dependency footprint, and failure isolation are healthy. Do not mark the line complete until F1 and F2 are fixed: owner metadata must not be presented as authorship, and citation offsets must actually locate their quotes in the returned content.
