# News provider independent verification

## Verdict

**FAIL**

The news-only test suite passes (11/11), the news provider typechecks in isolation, and the main runtime behaviors were independently exercised. Full project acceptance still fails because both `npm run build` and `npm run typecheck` fail in `src/providers/security/index.ts`. There is also a news-specific evidence-integrity defect: canonical-URL deduplication can retain citation quotes and offsets that do not belong to the selected `content`.

No provider code or shared source file was modified during this review. The only file authored by the reviewer is this report. The explicitly requested `npm run build` command regenerated `dist/` as its normal side effect.

## Required command evidence

Working directory: `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core`

| Command | Exit | Observed result |
|---|---:|---|
| `npm run build` | 2 | Failed with four TypeScript errors in `src/providers/security/index.ts`: TS2412 at lines 97, 98, 99 and TS4104 at line 490. |
| `node --test tests/providers/news.test.mjs` | 0 | 11 tests, 11 pass, 0 fail. |
| `npm run typecheck` | 2 | Same four TypeScript errors in `src/providers/security/index.ts`. |
| `./node_modules/.bin/tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck src/providers/news/index.ts` | 0 | No output; followed by `TARGETED_NEWS_TSC_OK`. |
| `npm ls --omit=dev --depth=0` | 0 | `agent-search-core@0.0.1` with `(empty)` runtime dependencies. |

The implementation report's stated blocker at `src/providers/arxiv/atom.ts:318` did not reproduce in this checkout. The current full-build blocker is the security provider, not news. This does not change the FAIL verdict because the required full commands still fail.

## Check matrix

1. **Normal path actually exercised — PASS.** The RSS fixture test performs a real local HTTP fetch, parses XML, filters by query, canonicalizes the URL, and returns evidence. An independent mixed-feed run also returned the expected single item while a second feed returned HTTP 503.
2. **Empty result is valid — PASS.** Tests cover no query matches and missing feed configuration. An independent empty RSS feed returned `items: []` with `empty_feed` and `no_matches` diagnostics.
3. **Timeout/abort/error isolation — PASS.** The suite covers per-feed timeout, external `AbortSignal`, and HTTP 503. The independent mixed-feed check confirmed a failing feed does not suppress a successful feed's item.
4. **Malformed/boundary format — PASS.** The suite covers malformed XML, unsupported roots, and streaming response-size limits. Independent parser checks also confirmed rejection of DOCTYPE, unclosed tags, mismatched tags, depth over 100, and node count over 50,000; standard/numeric entities, relative URLs, and CDATA behaved as intended.
5. **Stable IDs and required evidence fields — PASS.** Normal-path evidence includes `id`, `provider`, `kind`, `title`, `snippet`, `score`, `citations`, and `metadata`. Repeated searches produced the same ID, and the ID matched `stableId('news', canonicalUrl)`.
6. **No fabricated citations/dates/authors — FAIL.** Missing or invalid dates/authors are omitted rather than invented, and single-item citations match content slices. However, deduplication can combine citations from multiple source copies while selecting only one copy's `content`, leaving citation quotes/offsets that do not match the returned content. See F1 below.
7. **No forbidden dependency or license — PASS.** `package.json` has no runtime dependencies; `package-lock.json` contains only dev dependencies (`@types/node`, `typescript`, `undici-types`). News imports only local modules and Node/standard Web APIs. The project license is MIT.
8. **No writes outside assigned scope — PASS with command-side-effect note.** The reviewer wrote only `docs/research/providers/news-verify.md`. No provider or shared source file was edited. `npm run build` emitted `dist/` because that is the required command's defined behavior.

## Failures

### F1 — Dedupe can return citations that do not match selected content

Location: `src/providers/news/index.ts`, `dedupeByCanonicalUrl()` around lines 454–484.

Independent reproduction used two RSS feeds with the same canonical URL but different descriptions:

- Feed one content: `Short alpha source.`
- Feed two content: `Much longer beta source that becomes the selected content.`

The deduped evidence selected feed two's longer `content`, but retained both citations:

```json
{
  "content": "Much longer beta source that becomes the selected content.",
  "citations": [
    {
      "quote": "Short alpha source.",
      "start": 0,
      "end": 19,
      "slice": "Much longer beta so",
      "contained": false
    },
    {
      "quote": "Much longer beta source that becomes the selected content.",
      "start": 0,
      "end": 58,
      "slice": "Much longer beta source that becomes the selected content.",
      "contained": true
    }
  ]
}
```

This violates the evidence contract's expectation that citation offsets locate text in normalized content. The retained quote is real source text from a duplicate feed, but it is not evidence for the `content` field returned to the caller.

### F2 — Required full build and typecheck fail

Current errors:

```text
src/providers/security/index.ts(97,5): error TS2412: Type 'string | undefined' is not assignable to type 'string' with 'exactOptionalPropertyTypes: true'.
src/providers/security/index.ts(98,5): error TS2412: Type 'string | undefined' is not assignable to type 'string' with 'exactOptionalPropertyTypes: true'.
src/providers/security/index.ts(99,5): error TS2412: Type 'string | undefined' is not assignable to type 'string' with 'exactOptionalPropertyTypes: true'.
src/providers/security/index.ts(490,11): error TS4104: The type 'readonly NormalizedAdvisory[]' is 'readonly' and cannot be assigned to the mutable type 'NormalizedAdvisory[]'.
```

These errors are outside the news line, but they block the required full acceptance commands.

## Additional observations

- Atom entries with nested `<author><name>Bob</name><email>bob@example.com</email></author>` normalize to `Bobbob@example.com` because `xmlText()` concatenates child text without separators. The value is derived from the feed rather than fabricated, but the normalization is low quality and should be improved if author display matters.
- All verification used local mock HTTP servers and deterministic fixtures. Live internet feed compatibility remains **UNVER**.
- The provider is not exported from `src/index.ts`; this matches the current project pattern where provider factories are imported directly and supplied to `ProviderRegistry`/`SearchOrchestrator`, so it was not treated as a news-line failure.

## Independent behavior evidence

An inline Node verification run against local mock feeds produced:

```json
{
  "ok": true,
  "mixedFeedItems": 1,
  "mixedFeedDiagnostics": ["http_error"],
  "stableId": "b7cfa810688246b0c939ee03",
  "citationVerified": true,
  "includeContentFalseCitations": 0,
  "emptyDiagnostics": ["empty_feed", "no_matches"],
  "undatedFieldsAbsent": true,
  "atomNestedAuthor": "Bobbob@example.com",
  "atomContent": "Nested & content."
}
```

A separate XML boundary run confirmed entity decoding, relative URL resolution, CDATA handling, and rejection of DOCTYPE, malformed structure, excessive depth, and excessive node count.

## Conclusion

Do not mark the news line complete. Fix F1 so deduped citations are filtered or rebased against the selected content, then repair the unrelated security-provider compile errors and rerun all three required commands.
