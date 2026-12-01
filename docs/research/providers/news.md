# News provider prior-art and license gate

## Scope

RSS 2.0 / Atom aggregation for explicitly configured feeds, with local query/date filtering, canonical-URL deduplication, source-feed preservation, AbortSignal-aware fetching, timeout handling, and bounded response bodies.

No third-party runtime dependency is used. No source code was copied from the candidates below; the implementation is a deliberately small reimplementation over Node standard-library APIs.

## Candidates inspected

### 1. fast-xml-parser

- Repository: https://github.com/NaturalIntelligence/fast-xml-parser
- License: MIT, verified from the repository `LICENSE` and npm registry metadata.
- Maintenance: npm `fast-xml-parser@5.12.1` published `2026-11-13T09:55:51.043Z`; registry modified `2026-11-13T09:55:51.414Z`. GitHub commit recency is **UNVER** because the unauthenticated GitHub API returned HTTP 403 during this review.
- Size/dependencies: npm registry reports six runtime dependencies (`strnum`, `is-unsafe`, `xml-naming`, `fast-xml-builder`, `@nodable/entities`, `path-expression-matcher`).
- Exact source inspected: `src/xmlparser/XMLParser.js`, `XMLParser.parse()` (lines 20–45 in the inspected revision), which delegates tokenization/object construction to `OrderedObjParser.parseXml()` and optional `prettify()`.
- Decision: **reimplement**. The provider only needs a bounded XML subset for RSS/Atom and must prefer the Node standard library; pulling a general XML object builder plus six dependencies is disproportionate.
- Risks: a hand-written parser can miss uncommon XML constructs. Mitigations in this provider are explicit DOCTYPE rejection, bounded nesting/node counts, standard/numeric entity decoding, CDATA support, malformed-input diagnostics, and fixture tests.

### 2. rss-parser

- Repository: https://github.com/bobby-brennan/rss-parser
- License: MIT, verified from the repository `LICENSE` and npm registry metadata.
- Maintenance: npm `rss-parser@3.13.0` published `2023-04-11T22:23:28.212Z`; no newer npm release was present in the registry response. GitHub commit recency is **UNVER** because the unauthenticated GitHub API returned HTTP 403 during this review.
- Size/dependencies: npm registry reports `xml2js@^0.5.0` and `entities@^2.0.3` as runtime dependencies.
- Exact source inspected: `lib/parser.js`, `Parser.parseString()` (lines 33–71), `Parser.parseURL()` (lines 73–125), `buildAtomFeed()` / `parseItemAtom()` (from line 136), and `buildRSS2()` / `buildRSS()` / `parseItemRss()` (from lines 196/207/232).
- Decision: **reimplement**. Its feed normalization and redirect/timeout structure are useful references, but the project needs zero runtime dependencies and the latest npm release is several years old.
- Risks: RSS and Atom have many optional fields and namespaces. The provider supports the required RSS 2.0 and Atom core fields, reports unsupported/malformed feeds instead of silently pretending success, and leaves live compatibility **UNVER** until real feeds are tested.

### 3. node-feedparser

- Repository: https://github.com/danmactough/node-feedparser
- License: MIT, verified from the repository `LICENSE` and npm registry metadata.
- Maintenance: npm `feedparser@2.6.1` published `2026-11-02T19:09:50.331Z`; registry modified `2026-11-02T19:09:50.472Z`. GitHub commit recency is **UNVER** because the unauthenticated GitHub API returned HTTP 403 during this review.
- Size/dependencies: npm registry reports eight runtime dependencies, including `sax`, `readable-stream`, `addressparser`, and several Lodash helpers.
- Exact source inspected: `lib/feedparser.js`, `FeedParser.prototype.handleEnd()` (from line 140) and `FeedParser.prototype.handleItem()` (from line 854), including title/summary/date/link normalization.
- Decision: **reimplement**. The stream-oriented SAX architecture and dependency surface are excessive for a fetch-and-parse provider whose response body is capped before parsing.
- Risks: streaming parsers tolerate some recoverable XML errors that this parser will reject. That is an intentional safety/ predictability tradeoff; malformed feeds produce diagnostics and do not crash the orchestrator.

## Implementation decision

Use a small internal XML tokenizer/tree parser plus RSS/Atom normalization in `src/providers/news/`. Fetch with Node `fetch`, manual redirects, an explicit deadline, AbortSignal propagation, and a byte cap while streaming. Filter on normalized item text, apply date filters only when a valid publication date exists, deduplicate on `canonicalUrl()`, and retain the originating feed URL/title in evidence metadata.

## Verification boundary

Automated tests use local HTTP servers and deterministic XML fixtures only. Live internet feed compatibility is **UNVER**; no hosted search API, SearXNG instance, Exa, or Tavily service is required.

## Local verification evidence

- `node --test tests/providers/news.test.mjs`: **11/11 passed** against local mock HTTP servers. Coverage includes the two-item RSS fixture anchor, Atom date filtering, `maxAgeDays`, canonical-URL dedupe with source-feed merging, empty results, HTTP 503 isolation, timeout, external AbortSignal cancellation, malformed/unsupported XML, streaming response-size cap, redirects, and missing configuration.
- Targeted news typecheck passed: `./node_modules/.bin/tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck src/providers/news/index.ts`.
- `npm run build` was attempted twice and stopped after the same unrelated shared-tree failure twice, per the task stop condition: `src/providers/arxiv/atom.ts(318,31): error TS2349: This expression is not callable. Type 'String' has no call signatures.` The news files themselves were emitted to `dist` and their tests passed, but the required full build acceptance is **FAIL** until the arxiv line is repaired and the command is rerun.
- Full `npm run typecheck` was not retried after the repeated build failure because the task requires stopping after the same failure twice.
