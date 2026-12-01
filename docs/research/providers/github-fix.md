# GitHub provider remediation

## Scope

Fixed the two verified GitHub evidence-integrity defects without changing shared contracts or other providers.

## Root causes and fixes

1. **Repository/code ownership was projected as authorship.**
   - Repository normalization copied `owner.login` into `SearchEvidence.author`.
   - Code normalization copied `repository.owner.login` into `SearchEvidence.author`.
   - Repository owner is now emitted only as `metadata.owner`; code repository owner is emitted only as `metadata.repositoryOwner`.
   - Issue authorship remains sourced from `user.login`.

2. **Issue text-match citations used offset zero regardless of the fragment position.**
   - The previous code created every text-match citation with `start: 0`, even when the fragment occurred later in the issue body.
   - Text-match citations are now emitted only when `includeContent` returns the issue body and the exact fragment occurs in that body.
   - The citation uses `body.indexOf(fragment)` as `start` and `start + fragment.length` as `end`.
   - If the fragment is absent, or no content is returned, the text-match citation is omitted. The ordinary issue-body citation remains when content is returned.

## Regression coverage

Updated the existing repository and code assertions to require `author` to be absent while checking the explicit owner metadata. Added issue assertions that verify the text-match citation resolves exactly to its quote. Added a dedicated regression for a fragment that is not present in the issue body, covering both `includeContent: true` and `includeContent: false`.

Red run before the source fix: `13` tests, `10` pass, `3` fail. The failures reproduced repository-owner-as-author, code-owner-as-author, and emission of an unverifiable issue text-match citation.

## Verification

Run from the repository root:

```sh
npm run build
node --test tests/providers/github.test.mjs
npm run typecheck
```

Final results:

- `npm run build`: exit 0.
- `node --test tests/providers/github.test.mjs`: 13 tests, 13 pass, 0 fail.
- `npm run typecheck`: exit 0.

## Owner re-review (2026-12-01)

- Verdict: **PASS**. Both F1 and F2 match the intended evidence-integrity contract.
- Repository/code ownership is preserved only as explicit metadata; issue authorship remains sourced from `user.login`.
- Issue text-match citations now use real body offsets and are omitted when the fragment cannot be verified against returned content.
- Fresh GitHub-only compile plus `node --test tests/providers/github.test.mjs`: 13 tests, 13 pass, 0 fail.
- Fresh GitHub-only strict typecheck: exit 0.
- Full-tree build/typecheck was not rerun in this pass because site/knowledge provider blockers were reported by the lead; rerun after those lines are repaired.
- Detailed re-verification: `docs/research/providers/github-reverify.md`.

## Remaining risk

Live GitHub API behavior remains unverified; all automated evidence uses local mock HTTP responses. No shared contract, shared utility, other provider, package metadata, or lockfile was changed.
