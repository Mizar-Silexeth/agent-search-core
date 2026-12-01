# Security provider fix re-verification

- **Verdict: PASS**
- Re-verifier: `agent-5`, security provider line owner
- Verification time: 2026-12-01 00:56 UTC
- Runtime: Node `v24.20.0`
- Scope: all `src/providers/security/**`, `tests/providers/security.test.mjs`, and the three findings recorded in `security-verify.md`.

## Finding resolution

| Finding | Result | Evidence |
|---|---|---|
| `includeContent` could emit content with zero citations | **RESOLVED** | `toEvidence()` gates `content` on `citations.length > 0`; regression test with `descriptions: []` passes. |
| Impossible datetime could roll into a different valid date | **RESOLVED** | Calendar components are validated before `Date.parse()`; `2024-02-30T12:00:00` now yields no date. |
| KEV `dateAdded` was mislabeled as `publishedAt` | **RESOLVED** | KEV parser leaves `publishedAt` undefined and exposes `catalogAddedAt`/`dateAdded`; regression test passes. |

## Command evidence

Commands were run from `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core`.

```text
$ npm run build
> agent-search-core@0.0.1 build
> tsc -p tsconfig.json
[exit code: 0]

$ ./node_modules/.bin/tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck src/providers/security/index.ts
[exit code: 0]

$ node --test tests/providers/security.test.mjs
tests 17
pass 17
fail 0
cancelled 0
skipped 0
todo 0
[exit code: 0]

$ npm run typecheck
> agent-search-core@0.0.1 typecheck
> tsc -p tsconfig.json --noEmit
[exit code: 0]
```

The full-tree build and typecheck were also rerun after the earlier site/knowledge blockage was reported. Both passed, so there is no current full-tree compile blocker to record.

## Review notes

- The new tests exercise behavior through the public provider `search()` method and local mock HTTP servers; they are not shape-only assertions.
- The no-citation test confirms both `citations: []` and `content: undefined`.
- The invalid-date test confirms top-level and nested date fields are all absent rather than rolled forward.
- The KEV date test confirms catalog-addition metadata is preserved without fabricating a publication timestamp.
- Existing exact-CVE merge, severity, reference deduplication, stable ID, timeout, abort, malformed response, partial failure, and response-size tests still pass.
- No shared contracts, other providers, package manifests, or runtime dependencies were changed.

## Residual risks

- NVD public API rate limits and transient network failures remain possible; the provider isolates and diagnoses them.
- `knownExploited: false` continues to mean “not marked in the sources consulted”, not proof of no exploitation.
- Live API behavior was not rerun in this fix pass; prior live evidence remains recorded in `security.md` and `security-verify.md`. The fix changes only local evidence construction and date parsing.

## Conclusion

All three independent verification failures are resolved, the security suite passes 17/17, isolated security typecheck passes, and the full build/typecheck currently pass. The security line is acceptable as **PASS** for this fix round.
