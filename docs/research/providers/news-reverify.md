# News provider re-verification

## Verdict

**PASS for the news line; full-tree acceptance remains blocked.**

Both news-specific defects reported in `news-verify.md` are closed. The news suite passes 11/11 and the provider typechecks in isolation. The required full build still fails in another provider, so this report does not claim that all project acceptance commands pass.

This report supersedes the news-specific FAIL portions of `news-verify.md`. It does not erase that historical report.

## Command evidence

Working directory: `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core`

| Command | Exit | Observed result |
|---|---:|---|
| `node --test tests/providers/news.test.mjs` | 0 | 11 tests, 11 pass, 0 fail, 0 skipped. |
| `./node_modules/.bin/tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck src/providers/news/index.ts` | 0 | No output. |
| `npm run build` | 2 | `src/providers/site/index.ts(357,58): error TS2345`: `allowInsecureLocalhost` is missing from the `FetchTextOptions` argument. |

Full `npm run typecheck` was not rerun because it would exercise the same currently blocked shared tree; the requested isolated news typecheck passed.

## Re-verification matrix

1. **RSS fixture anchor — PASS.** A local two-item RSS feed returns only the item whose title contains the query.
2. **Atom parsing and date filters — PASS.** Atom entries parse correctly; inclusive `since`/`until` and `maxAgeDays` filtering return the expected item.
3. **Canonical-URL dedupe — PASS.** Tracking parameters and fragments are normalized, duplicate items collapse to one evidence record, and both source feeds remain in `metadata.sourceFeeds`.
4. **Citation integrity after dedupe — PASS.** The selected longer content owns the returned citation. The test verifies both quote equality and `content.slice(start, end)`.
5. **Atom author normalization — PASS.** Nested `<name>` and `<email>` are separated by a space: `Bob bob@example.com`.
6. **Empty/error/timeout/abort/malformed/size/redirect paths — PASS.** The suite covers each path with local servers and deterministic fixtures.
7. **Stable ID and required fields — PASS.** The normal path checks `stableId('news', canonicalUrl)` and all required evidence fields.
8. **Dependency and license boundary — PASS.** No new dependency was introduced; the provider continues to use Node standard-library/Web APIs and local modules only.
9. **Full project build — FAIL outside news.** The current blocker is `src/providers/site/index.ts:357`; no site or knowledge source was edited by this review.

## Residual risks

- Full acceptance must be rerun after the site/knowledge lines compile.
- Live RSS/Atom compatibility remains **UNVER** because verification intentionally used no live external APIs.
- The hand-written XML parser remains a bounded RSS/Atom subset; DOCTYPE is rejected and depth/node/response limits are enforced.
