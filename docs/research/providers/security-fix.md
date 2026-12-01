# Security provider evidence-integrity fix note

- Date: 2026-12-01 UTC
- Scope: `src/providers/security/**`, `tests/providers/security.test.mjs`
- Trigger: independent verification in `security-verify.md` reproduced three evidence-contract failures.

## Changes

### 1. Do not emit `content` without a verbatim citation

`toEvidence()` now computes citations first and adds `content` only when `includeContent` is true **and** at least one citation exists. Records with no KEV/NVD description still return their metadata and snippet, but no uncited body.

- Code: `src/providers/security/index.ts:417-429`
- Regression test: `tests/providers/security.test.mjs:433-464`
- Test fixture: NVD record with `descriptions: []` and `includeContent: true`
- Expected: `citations: []` and `content: undefined`

### 2. Reject impossible datetime calendar dates instead of rolling them over

`normalizeDate()` now validates the year/month/day prefix before calling `Date.parse()`. The validation handles leap years and month lengths. Date-only values use `setUTCFullYear()` so years below 100 are not affected by the `Date.UTC` 1900 offset.

- Code: `src/providers/security/parse.ts:50-90`
- Regression test: `tests/providers/security.test.mjs:466-498`
- Test fixture: `2024-02-30T12:00:00`
- Expected: `publishedAt`, `lastModifiedAt`, and both nested date fields are `undefined`

### 3. Keep CISA KEV `dateAdded` separate from publication time

KEV-only records no longer set `publishedAt`. The catalog-addition date remains available as `metadata.catalogAddedAt` and the compatibility alias `metadata.dateAdded`. Date filtering and ranking still fall back to `dateAdded` when no publication timestamp exists.

- Code: `src/providers/security/parse.ts:319-344`, `src/providers/security/index.ts:361-405`
- Regression test: `tests/providers/security.test.mjs:500-513`
- Expected: `publishedAt` is absent; `catalogAddedAt` and `dateAdded` are `2024-04-12T00:00:00.000Z`

## Compatibility and scope

- No shared contract, other provider, package manifest, or shared documentation was changed.
- No runtime dependency was added.
- Stable evidence IDs and KEV/NVD merge behavior are unchanged.
- The three new tests are local mock-server tests; they do not call live APIs.

## Verification

```text
npm run build                         exit 0
isolated security tsc --noEmit        exit 0
node --test tests/providers/security.test.mjs
                                     17 tests, 17 pass, 0 fail
npm run typecheck                     exit 0
```

The earlier full-tree build blockage from other provider lines was no longer present at verification time; both full build and full typecheck passed.
