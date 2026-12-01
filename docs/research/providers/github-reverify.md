# GitHub provider fix re-verification

- Re-verified at: `2026-12-01T00:54:38Z`
- Reviewer: original GitHub provider line owner
- Verdict: **PASS** for the two evidence-integrity fixes
- Scope: review of `src/providers/github/index.ts`, `tests/providers/github.test.mjs`, `src/types.ts`, and the existing GitHub research/verification notes. No other provider or shared contract was modified.

## Review findings

### F1 — owner/author projection: resolved

- Repository `owner.login` is no longer emitted as `SearchEvidence.author`; it is preserved as `metadata.owner`.
- Code `repository.owner.login` is no longer emitted as `SearchEvidence.author`; it is preserved as `metadata.repositoryOwner`.
- Issue `author` remains sourced from `user.login`, which is the actual issue author field.
- Regression assertions require repository/code `author` to be absent while checking the explicit owner metadata.

This matches the intended contract: ownership is metadata, not authorship.

### F2 — issue text-match citation offsets: resolved

- Issue text-match citations are emitted only when `includeContent` returns the issue body and the exact fragment occurs in that body.
- `start` is computed with `body.indexOf(fragment)`; `end` is `start + fragment.length`.
- If the fragment is absent, the text-match citation is omitted. The ordinary issue-body citation remains when content is returned.
- When `includeContent` is false, no issue text-match citation is emitted. This is conservative but valid: it avoids offsets that cannot be checked against returned content.

The regression test verifies `content.slice(start, end) === quote`, not just quote text.

## Fresh command evidence

Commands were run from `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core`.

### GitHub-only compile and tests

```sh
./node_modules/.bin/tsc --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck --rootDir src --outDir dist --declaration src/providers/github/index.ts
node --test tests/providers/github.test.mjs
```

Result: exit 0; 13 tests, 13 pass, 0 fail, 0 cancelled, 0 skipped.

### GitHub-only strict typecheck

```sh
./node_modules/.bin/tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck src/providers/github/index.ts
```

Result: exit 0; no diagnostics.

## Full-tree status

The full-tree `npm run build` / `npm run typecheck` was not rerun in this pass because the lead reported active blockers in the site and knowledge provider lines. GitHub itself compiles and typechecks in isolation. Full-tree acceptance should be rerun after those lines are repaired.

## Remaining risks

- Live GitHub API behavior remains `UNVER`; all automated evidence uses local mock HTTP responses.
- The fix intentionally drops issue text-match citations when no returned content is available to verify offsets. This reduces citation richness but does not fabricate evidence.
- No runtime dependency, shared contract, package metadata, lockfile, or other provider was changed.
