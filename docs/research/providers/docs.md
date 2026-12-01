# Official documentation provider: prior-art and license gate

Inspection date: 2026-11-30 (UTC). No third-party code or runtime dependency is used by this provider.

## Candidates inspected

### 1. Sitemaps XML protocol (official specification)

- URL: https://www.sitemaps.org/protocol.html
- License: not applicable to the protocol; no specification text or code is copied into the project.
- Maintenance: the fetched protocol page states `Last Updated: Monday, November 21, 2016`; the specification is stable but not actively revised.
- Exact source: `Sitemap XML format`, `XML tag definitions`, and `Sitemap index file format` sections; elements `<urlset>`, `<url>`, `<loc>`, `<lastmod>`, `<sitemapindex>`, and `<sitemap>`; documented limits of 50,000 URLs and 50 MB per uncompressed sitemap.
- Decision: **adapt** the protocol semantics in a small standard-library parser.
- Risks: real sitemaps can be large, gzip-compressed, namespaced, or malformed. The provider therefore caps bytes and URL counts, supports sitemap indexes, decodes XML entities, and reports malformed documents instead of silently treating them as empty.

### 2. Mozilla Readability

- Repository: https://github.com/mozilla/readability
- License: Apache-2.0, verified from https://raw.githubusercontent.com/mozilla/readability/main/package.json (`@mozilla/readability` 0.6.0). Full license-file retrieval was UNVER because the raw host intermittently failed TLS and the guessed license paths returned 404.
- Maintenance: UNVER. The default branch source was reachable and package version 0.6.0 was present; GitHub API metadata was unavailable during inspection.
- Exact source: https://raw.githubusercontent.com/mozilla/readability/main/Readability.js, `Readability.prototype.parse()` (source offset approximately 88,917 in the inspected snapshot).
- Decision: **reimplement** a deliberately small readable-text extractor using Node standard library only.
- Risks: Readability is a full DOM-based extraction library and would add a substantial dependency tree for this provider's bounded sitemap use case. The local extractor is less capable on adversarial page layouts; it removes common boilerplate elements and never claims DOM-level readability scoring.

### 3. fast-xml-parser

- Repository: https://github.com/NaturalIntelligence/fast-xml-parser
- License: MIT, verified from https://raw.githubusercontent.com/NaturalIntelligence/fast-xml-parser/master/LICENSE and package metadata (`fast-xml-parser` 5.12.1).
- Maintenance: UNVER. The `master` source and package metadata were reachable; GitHub API metadata was unavailable during inspection.
- Exact source: https://raw.githubusercontent.com/NaturalIntelligence/fast-xml-parser/master/src/xmlparser/XMLParser.js, `XMLParser.parse(xmlData, validationOption)`.
- Decision: **reimplement** the narrow sitemap subset rather than depend on the package.
- Risks: a general XML parser brings validation, entity, and conversion behavior beyond sitemap needs. The local parser intentionally accepts only the sitemap elements required here and flags unsupported/malformed roots.

### 4. Docusaurus sitemap plugin

- Repository: https://github.com/facebook/docusaurus (package repository points to https://github.com/meta/docusaurus.git)
- License: MIT, verified from https://raw.githubusercontent.com/facebook/docusaurus/main/LICENSE and `packages/docusaurus-plugin-sitemap/package.json` (`@docusaurus/plugin-sitemap` 4.0.0).
- Maintenance: UNVER. Default-branch source was reachable; exact last commit/release date was not available because GitHub API access failed.
- Exact source: https://raw.githubusercontent.com/facebook/docusaurus/main/packages/docusaurus-plugin-sitemap/src/index.ts (`pluginSitemap`) and https://raw.githubusercontent.com/facebook/docusaurus/main/packages/docusaurus-plugin-sitemap/src/createSitemap.ts (`createSitemap`, `getSitemapRoutes`, `createDefaultCreateSitemapItems`).
- Decision: **adapt** only the semantic point that sitemap entries represent canonical documentation routes and may carry `lastmod`; no code is copied.
- Risks: Docusaurus generates sitemaps from framework route metadata, while this provider consumes arbitrary configured sitemaps. The provider cannot infer framework-specific titles or publication dates and does not fabricate them.

## Implementation decision

The provider uses only Node standard library APIs plus the project's shared `stableId`/`canonicalUrl` helpers. It implements:

- configured roots expanded to `<root>/sitemap.xml`, plus explicit sitemap URLs;
- recursive sitemap-index discovery with byte, sitemap, and URL caps;
- origin/root allowlisting for sitemap-discovered pages and redirects;
- query-term filtering and deterministic ranking;
- optional bounded HTML fetching and readable-text extraction, including depth-tracked hidden-subtree filtering for `hidden`, `aria-hidden`, and inline `display:none`/`visibility:hidden`;
- verbatim citations with offsets into normalized extracted content;
- diagnostics for configuration, upstream, timeout, abort, malformed XML, oversize bodies, and empty results.

No Exa/Tavily API, SearXNG service, AGPL/GPL code, or custom-licensed code is used.

## Acceptance verification

Verified on 2026-11-30 and re-verified on 2026-12-01 (UTC) from the `agent-search-core` repository root:

- `npm run build` — exit 0.
- `node --test tests/providers/docs.test.mjs` — exit 0; 12 tests, 12 pass, 0 fail.
- `npm run typecheck` — exit 0.

The tests use local `127.0.0.1` mock HTTP servers only. They cover the fixture anchor, sitemap indexes, XML entities/namespaces/CDATA, URL canonicalization, scope filtering, readable-text extraction, quoted/unquoted hidden-text filtering, citation offsets, empty results, timeout, external abort, malformed XML, response-size limits, upstream HTTP errors, redirect blocking, stable IDs, and per-search configuration.

## Live verification

UNVER. Acceptance tests use local mock HTTP servers only; no live external documentation API is required or contacted.
