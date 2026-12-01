# Provider line cards v1

## github

Goal: GitHub repository and issue evidence search. Use GitHub REST API with optional `GITHUB_TOKEN`; unauthenticated mode must still work for repository search. Normalize repository metadata and stable URLs. Code search may be included only when token is present; otherwise return a diagnostic, not a failure.

Fixture anchor: query `sqlite-vec` must rank `https://github.com/asg017/sqlite-vec` first when the mock API returns it.

## npm

Goal: npm package search and metadata. Use `https://registry.npmjs.org/-/v1/search`; optionally fetch package metadata for version/date. Normalize package name, version, description, keywords, publisher, date.

Fixture anchor: query `dsh-client-ui-task-board` must return `@linxin666/dsh-client-ui-task-board` with registry URL.

## arxiv

Goal: Arxiv Atom API search. Use `https://export.arxiv.org/api/query`; parse Atom without third-party dependencies; honor AbortSignal and a conservative request interval. Extract title, authors, abstract, published, updated, categories, abs/pdf URLs.

Fixture anchor: query `Beyond Goldfish Memory` must return arXiv `2107.07567`.

## docs

Goal: generic official-documentation provider driven by configured roots/sitemaps. Discover sitemap URLs, filter by query terms, optionally fetch and extract readable text. No hardcoded dependency on a single docs vendor.

Fixture anchor: a mock sitemap containing `/guide/install` and `/api/config` must return the install page for query `install`.

## security

Goal: security advisory evidence from CISA KEV JSON and NVD CVE API. Support catalog search by CVE/vendor/product and exact CVE lookup. Normalize severity, dates, references, known-exploited flag.

Fixture anchor: a mock KEV catalog containing `CVE-2024-3400` must return it with `knownExploited: true`.

## news

Goal: RSS/Atom feed aggregator for configured feeds. Parse RSS 2.0 and Atom, filter by query terms and date, dedupe by canonical URL, preserve source feed.

Fixture anchor: a mock RSS feed with two items must return the item whose title contains the query and exclude the other.

## site

Goal: user-specified site search. Accept configured allowlisted domains/URLs, discover sitemap, fetch candidate pages, extract title/text, and enforce the allowlist after redirects.

Fixture anchor: a mock sitemap and page under `https://docs.example.com` must be returned; a redirect to `https://evil.example` must be blocked.

## knowledge

Goal: local knowledge-base search over Markdown/JSON/text files. Use Node built-in SQLite FTS5 if available, otherwise an in-memory inverted index. Chunk by headings, return file/line/heading locators and verbatim citations. Never read outside configured roots.

Fixture anchor: a temporary Markdown file with a `## Rollback` section must be found by query `rollback` with a locator containing that heading.
