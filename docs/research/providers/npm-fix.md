# npm publisher/author fix review

Reviewed on 2026-12-01 UTC.

## Problem

The initial npm provider set `SearchEvidence.author` from `package.publisher.username`. Those fields describe different things:

- `publisher` is the registry account that published the returned package version.
- `author` is the package author declared in package metadata, when the registry search response includes it.

Conflating them can misattribute a package to the publishing account, especially for scoped packages, teams, and automated releases.

## Fix reviewed

- `src/providers/npm/normalize.ts` now normalizes `package.author` separately through `normalizeAuthor()`.
- `normalizeAuthor()` accepts the two npm author shapes relevant to search results: a string or an object with a non-empty `name`.
- `SearchEvidence.author` is emitted only when that explicit author field exists.
- `package.publisher` remains normalized under `metadata.publisher`; it is no longer used as an author fallback.
- `tests/providers/npm.test.mjs` adds a regression test covering publisher-only packages, object-form authors, and string-form authors. The fixture anchor also now asserts that a publisher-only result has no fabricated `author`.

## Verdict

PASS. The fix matches the npm data model, preserves publisher metadata, avoids inventing missing authors, and does not change shared contracts or other provider lines. No dependency was added.

## Residual risks

- The npm search endpoint may omit `author` even when package metadata contains it. The provider correctly leaves `SearchEvidence.author` undefined rather than guessing or performing an N+1 metadata fetch.
- Author email and URL are not surfaced; only the explicit author name is normalized into `SearchEvidence.author`.
