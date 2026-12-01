# News provider fix review

## Scope

Reviewed the follow-up changes that closed the two news-specific findings from `news-verify.md`:

1. Canonical-URL deduplication could retain citation quotes/offsets from a duplicate source that did not belong to the selected `content`.
2. Atom nested authors were concatenated without a separator (`Bobbob@example.com`).

No provider code or shared source file was modified during this review.

## Finding closure

### F1 — Deduped citations mixed across sources: CLOSED

Location: `src/providers/news/index.ts:455-510`.

The dedupe path now:

- selects one `contentSource` together with its `content`;
- validates every citation against that exact content, including integer offsets and slice equality;
- removes duplicate citations;
- drops `content` and citations together if no valid citation remains.

This prevents a quote from feed A from being returned beside feed B's selected content. The regression test at `tests/providers/news.test.mjs:132-160` uses two feeds with the same canonical URL and different descriptions, then asserts that the returned content and citation slice match.

### F2 — Atom author separator: CLOSED

Location: `src/providers/news/feed.ts:85-93`.

Atom authors are normalized by reading `<name>` and `<email>` separately and joining present parts with a space. The fallback still handles simple text-only author elements. The Atom fixture now asserts `Bob bob@example.com` at `tests/providers/news.test.mjs:123`.

## Fresh verification

| Command | Exit | Result |
|---|---:|---|
| `node --test tests/providers/news.test.mjs` | 0 | 11 tests, 11 pass, 0 fail. |
| `./node_modules/.bin/tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck src/providers/news/index.ts` | 0 | No output. |
| `npm run build` | 2 | Blocked outside news: `src/providers/site/index.ts(357,58)` missing required `allowInsecureLocalhost` in `FetchTextOptions`. |

The generated `dist/src/providers/news/` files contain the new `citationMatchesContent` and `atomAuthor` implementations, so the passing tests exercised the updated code rather than stale output.

## Remaining boundary

The news line is internally green. Full-tree acceptance remains pending until the site/knowledge compile blockers are repaired and `npm run build` plus `npm run typecheck` are rerun. Live internet feed compatibility remains **UNVER**; all tests use local mock servers and deterministic fixtures.
