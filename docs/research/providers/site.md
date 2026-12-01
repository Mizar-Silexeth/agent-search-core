# Site provider prior-art and license gate

## Scope and decision

The site provider performs user-scoped search over explicitly allowlisted HTTP(S) domains or URL prefixes. It discovers sitemaps (including sitemap indexes and `robots.txt` sitemap declarations), fetches candidate pages, extracts readable text, and re-checks the allowlist on every redirect hop.

**Implementation decision: reimplement a small standard-library-only subset.** No runtime dependency is added. The candidates below were inspected at source level; their licenses permit adaptation, but their full DOM/XML/HTTP stacks are larger than this provider needs. No AGPL/GPL/custom-licensed code is copied.

## Candidates inspected

### 1. Mozilla Readability

- Repository: https://github.com/mozilla/readability
- License: Apache-2.0. Verified in `package.json` and the header of `Readability.js`.
- Maintenance: latest entry in the repository commit feed was `2026-07-09T11:32:19Z` (https://github.com/mozilla/readability/commits/main.atom).
- Size/stars: UNVER (GitHub API returned HTTP 403 during this run).
- Exact source inspected:
  - `Readability.js`, `Readability.prototype.parse()` at line 2747: removes scripts, prepares the document, extracts an article, post-processes it, and derives an excerpt.
  - `Readability.js`, `Readability.prototype._prepDocument()` at line 669: strips style/script-related noise before extraction.
  - Source: https://raw.githubusercontent.com/mozilla/readability/main/Readability.js
- Decision: **reimplement**. Only deterministic title/text extraction is required; pulling in a DOM implementation plus Readability would add dependencies and make fixture behavior less predictable.
- Risks: Readability's article heuristics can discard useful documentation text. The local extractor therefore favors visible body/main text and explicitly removes script/style/navigation noise rather than trying to identify a single article.

### 2. sitemap.js

- Repository: https://github.com/ekalinin/sitemap.js
- License: MIT. Verified in `LICENSE` and `package.json`.
- Maintenance: latest entry in the repository commit feed was `2026-10-19T22:24:46Z` (https://github.com/ekalinin/sitemap.js/commits/master.atom).
- Size/stars: UNVER (GitHub API returned HTTP 403 during this run).
- Exact source inspected:
  - `lib/sitemap-parser.ts`, `XMLToSitemapItemStream` at line 93: transforms sitemap XML into normalized entries.
  - `lib/sax-parser-stream.ts`, `SaxParserStream` at line 25: SAX setup, character-data buffering, error collection, backpressure, and `maxEntries` enforcement.
  - `cli.ts`, lines 153–158: the `--parse` pipeline composes `XMLToSitemapItemStream` with JSON output.
  - `tests/sitemap-parser.test.ts` and `tests/sitemap-index.test.ts`: inspected for CDATA, malformed-input, and sitemap-index coverage.
  - Source: https://raw.githubusercontent.com/ekalinin/sitemap.js/master/lib/sitemap-parser.ts
- Decision: **reimplement**. The provider needs only `<urlset>` and `<sitemapindex>` with `<loc>`/`<lastmod>`; adding `sax` and the package's stream/type stack is unnecessary.
- Risks: the local parser is intentionally not a general XML parser. It supports the sitemap constructs needed here, rejects DTD/entity declarations, validates nesting, and caps entries.

### 3. htmlparser2

- Repository: https://github.com/fb55/htmlparser2
- License: MIT. Verified in `LICENSE` and `package.json`.
- Maintenance: latest entry in the repository commit feed was `2026-11-30T12:43:32Z` (https://github.com/fb55/htmlparser2/commits/master.atom).
- Size/stars: UNVER (GitHub API returned HTTP 403 during this run).
- Exact source inspected:
  - `src/Parser.ts`, `Parser` at line 273 and constructor at line 311: callback-based HTML tokenizer with HTML-mode tag/attribute normalization.
  - Callback sites for `onopentag`, `ontext`, and `onclosetag` were inspected in the same file.
  - Source: https://raw.githubusercontent.com/fb55/htmlparser2/master/src/Parser.ts
- Decision: **reimplement**. `htmlparser2` currently brings `domelementtype`, `domhandler`, `domutils`, and `entities`; a bounded tolerant scanner is sufficient for search snippets and citations.
- Risks: malformed HTML handling differs from a full HTML5 parser. The provider treats extraction as best-effort, skips pages with no readable text, and never invents citations.

### 4. Undici fetch implementation

- Repository: https://github.com/nodejs/undici
- License: MIT. Verified in `LICENSE`.
- Maintenance: latest entry in the repository commit feed was `2026-11-30T22:42:57Z` (https://github.com/nodejs/undici/commits/main.atom).
- Size/stars: UNVER (GitHub API returned HTTP 403 during this run).
- Exact source inspected:
  - `lib/web/fetch/index.js`, `fetch(input, init)` at line 160.
  - Same file, lines 1244–1250: `redirect: 'manual'` returns the actual redirect response in Node rather than an opaque browser response.
  - Same file, `httpRedirectFetch()` at line 1268: default redirect-following logic, including scheme checks and the redirect-count cap.
  - Source: https://raw.githubusercontent.com/nodejs/undici/main/lib/web/fetch/index.js
- Decision: **adapt behavior, not code**. Use Node's built-in `fetch` with `redirect: 'manual'`, validate each `Location` before the next request, and enforce the same allowlist on sitemap and page redirects.
- Risks: allowlisting a hostname does not prevent DNS rebinding if the operator explicitly trusts that hostname. Redirect loops, missing `Location`, credentials in URLs, non-HTTP(S) schemes, oversized bodies, aborts, and timeouts are handled explicitly.

## Dependency and live-verification status

- Runtime dependencies added: **none**.
- Hosted search APIs used: **none**.
- Live external-site verification: **UNVER**. Acceptance is intentionally based on local mock servers and deterministic fixtures; no test contacts a live external API.
- Residual risk: sitemap and HTML dialects outside the exercised subset may produce fewer results. Such responses are reported through diagnostics rather than treated as successful evidence.

## Allowlist semantics implemented

- A bare domain rule matches the host and its subdomains. A rule written with an explicit scheme matches only that host; URL-prefix rules can be used for narrower path scopes.
- A URL rule matches the same origin and either the exact path or a path-segment prefix (`/docs` matches `/docs` and `/docs/...`, not `/docs-evil`).
- Sitemap and `robots.txt` discovery may fetch same-origin discovery endpoints even when the page allowlist is a narrower URL prefix. Every discovered page and every redirect hop is still checked against the page allowlist.
- If only sitemap URLs are configured, their hostnames become the initial domain allowlist. If neither domains nor URLs nor sitemaps are configured, `query.filters.domains` can provide the per-search allowlist.
- Redirect handling is manual: the provider validates the resolved `Location` before issuing the next request. A blocked redirect produces a diagnostic and no evidence from that fetch.

## Acceptance evidence

Run from the `agent-search-core` repository root:

```text
npm run build                         exit 0
node --test tests/providers/site.test.mjs
                                    13 tests, 13 pass, 0 fail
npm run typecheck                     exit 0
```

The deterministic fixture test returns `https://docs.example.com/guide/install` and records zero requests to `https://evil.example`; the redirect is rejected with `site_page_redirect_blocked` before the next fetch.
