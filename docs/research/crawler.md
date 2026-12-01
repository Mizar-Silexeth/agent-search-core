# Crawler prior-art and license gate

## Decision

Implement the crawler with Node standard-library modules only: `node:sqlite` for the persistent frontier, `node:dns`, `node:net`, `node:crypto`, and built-in `fetch`. The robots matcher and bounded HTML extractor are reimplemented; the SSRF and manual-redirect behavior adapts the already audited site-provider approach. Playwright is an optional, default-off browser renderer and is not required for static crawling.

## Candidates inspected

### 1. Node.js SQLite API

- URL: https://nodejs.org/docs/latest-v24.x/api/sqlite.html
- License: Node.js is MIT; SQLite is public domain.
- Maintenance: official Node 24 LTS documentation, inspected at v24.23.0.
- Exact source/API: `lib/sqlite.js`; `DatabaseSync`, `database.exec()`, `database.prepare()`, `StatementSync.run()`, `StatementSync.all()`, and `StatementSync.get()`.
- Decision: **depend on the Node built-in**. It provides synchronous transactions and prepared statements without adding a package or native build step.
- Risks: `node:sqlite` is a release candidate in Node 24 and emits an experimental warning in some versions. The project already requires Node >=24.

### 2. RFC 9309 Robots Exclusion Protocol

- URL: https://www.rfc-editor.org/rfc/rfc9309.html
- License: IETF Trust; code components are Revised BSD.
- Maintenance: Standards Track, published September 2022; current canonical RFC.
- Exact sections: 2.2.1 user-agent matching, 2.2.2 longest-match allow/disallow precedence, 2.2.3 `*` and `$`, 2.3.1.3 unavailable 4xx behavior, 2.3.1.4 unreachable/5xx complete-disallow behavior, 2.4 caching, and 2.5 minimum 500 KiB parsing limit.
- Decision: **reimplement the required subset** directly from the normative rules.
- Risks: `Crawl-delay` is non-standard and treated as an optional operator hint. Robots is not an authorization mechanism.

### 3. robots-parser

- Repository: https://github.com/samclarke/robots-parser
- License: MIT, verified in `LICENSE.md`.
- Maintenance: latest commit-feed entry `2026-11-26T14:01:02Z`.
- Exact source inspected: `Robots.js` functions `parseRobots()`, `matches()`, `findRule()`, and `Robots.prototype.isAllowed()`; README documents RFC 9309 coverage and wildcard/end-anchor support.
- Decision: **reimplement**. The package is suitable, but the crawler needs only a bounded matcher and prefers zero runtime dependencies.
- Risks: percent-encoding and wildcard semantics are easy to get subtly wrong; tests cover longest-match, allow tie-break, wildcard, and end-anchor cases.

### 4. Undici fetch implementation

- Repository: https://github.com/nodejs/undici
- License: MIT, verified in `LICENSE`.
- Maintenance: latest commit-feed entry `2026-11-30T22:42:57Z`.
- Exact source inspected: `lib/web/fetch/index.js`, `fetch(input, init)` and the `redirect: 'manual'` branch; default redirect following is implemented by `httpRedirectFetch()`.
- Decision: **adapt behavior using Node built-in `fetch`**. Redirects are handled manually so network policy and robots can be rechecked before every hop.
- Risks: DNS rebinding is not fully eliminated because policy validation and `fetch` resolve separately.

### 5. Mozilla Readability

- Repository: https://github.com/mozilla/readability
- License: Apache-2.0, verified in the `Readability.js` header and package metadata.
- Maintenance: latest commit-feed entry `2026-07-09T11:32:19Z`.
- Exact source inspected: `Readability.js`, `Readability.prototype.parse()` and `_prepDocument()`.
- Decision: **reimplement a bounded visible-text extractor**. Full article extraction would add a DOM dependency and can discard documentation text.
- Risks: the local extractor is not a full HTML5 parser; malformed or highly dynamic pages may yield less text.

## Security and operational notes

- Every initial URL and redirect target is classified before fetch. Public HTTPS is the default; loopback is available only through the explicit `allowInsecureLocalhost` operator option.
- Robots fetch failures are handled conservatively: 4xx means unavailable/allow, while network errors and 5xx mean complete disallow.
- The frontier stores per-host `next_allowed_at` timestamps so rate limiting survives crawler restarts.
- Content hashes are unique in SQLite. A repeated hash is recorded as a duplicate instead of being emitted as a second document.
- Incremental crawls skip indexed URLs unless `force` is requested; forced refreshes send `If-None-Match` / `If-Modified-Since` and honor 304 responses.

## Public API

- `createCrawler(options)` returns a `Crawler` with `crawl(seeds, request)`, `crawlUrl(url, request)`, `enqueue()`, `run()`, `stats()`, and `close()`.
- Module-level `crawlUrl(url, options)` / `crawl(url, options)` provide the CLI/MCP single-URL adapter and close the temporary in-memory crawler after use.
- `SqliteFrontier` is exported for direct persistent-frontier use.
- `parseRobots()` and `extractCrawlDocument()` are exported for deterministic unit tests.

## Optional browser rendering

### Playwright admission audit

- Package: `playwright@1.65.2` and `playwright-core@1.65.2`.
- Source level: A — official npm tarballs were downloaded and unpacked for inspection; no code was copied into the project.
- License: Apache-2.0, verified in both package `LICENSE` files and package metadata.
- Integrity:
  - `playwright`: `sha512-Bfg9lfUnqknFzjWrvz2GMckl656TWYwDHiR+T8MQK1V+Sp1D+ODuxpcsnMQ31BYH+LBiKs6kXRMInesqO8F41w==`
  - `playwright-core`: `sha512-aHu9F46Mx5ha9iiB+VLZMUUtex3PBw4am9MHptc0IXaJhz++6YXsH96eEyThwCwMkIUiB8TdZcwXqnb3xKDzmA==`
- Maintenance: Playwright repository commit feed latest entry `2026-12-01T20:31:33Z`.
- Four checks:
  - Screen/UI registration: none in the library import path.
  - Remote content/self-update: no telemetry or self-update call in the library import/launch path. Browser download URLs in `playwright-core` are reached only by the explicit CLI install flow.
  - Telemetry: no `sendBeacon`, PostHog, Sentry, or heartbeat call found in the inspected package sources.
  - External domains: `cdn.playwright.dev`, `playwright.download.prss.microsoft.com`, and Microsoft Edge update endpoints exist only for explicit browser installation/update tooling.
- Decision: **optional depend**. `playwright@1.65.2` is pinned as an exact devDependency and optional peerDependency; `peerDependenciesMeta.playwright.optional=true`. Static crawling does not import it.
- Residual risk: browser binaries are not bundled by `npm install --ignore-scripts`; operators must install a matching Chromium build before enabling the built-in renderer. A missing binary produces a diagnostic and static fallback.

### Renderer design

- `createPlaywrightRenderer()` lazy-loads `playwright` only on first render, launches headless Chromium, blocks service workers, uses a per-render context, and closes the browser after an idle timeout.
- The injected `BrowserRenderer` interface receives the URL, signal, timeout, byte limit, user agent, and a `validateUrl` callback.
- The built-in renderer routes every request through `validateUrl` before `route.continue()`, covering navigations, redirects, and subresources. The crawler also validates the initial and final URLs itself.
- The crawler wraps injected renderers with its own timeout/abort race, checks rendered HTML size, and falls back to static HTTP on render failure. External cancellation does not fall back.
- Browser rendering is enabled only by `render: true`; providing a renderer alone leaves the static fast path unchanged.

### Prior art for renderer lifecycle

- Vane `src/lib/scraper.ts` at commit `348feca3e378fb4157b217724ed508dc707f853f`: inspected `initBrowser()`, `scheduleIdleKill()`, and `scrape()` for lazy browser launch, per-URL context, navigation timeout, and idle cleanup. Decision: **adapt lifecycle**, not code.
- Playwright `packages/playwright-core/src/client/browserType.ts` and `server/browserType.ts` at tag `v1.65.2`: inspected `BrowserType.launch()` and `_prepareToLaunch()`; launch uses an installed executable and does not auto-download a missing browser. Decision: **depend on the public API**.

## Acceptance evidence

```text
npm run build
exit 0

node --test tests/crawler.test.mjs
19 tests, 19 pass, 0 fail, 0 cancelled, 0 skipped
duration_ms 404.265208

npm run typecheck
exit 0

npm test
258 tests, 258 pass, 0 fail, 0 cancelled, 0 skipped
```

The suite uses local loopback mock servers with `allowInsecureLocalhost: true` plus deterministic fetch fixtures. It covers normal fetch/extraction/link following, robots disallow, private/loopback blocking, in-scope and blocked redirects, timeout, response-size cap, content-hash deduplication, incremental skip/304, per-host rate limiting, SQLite reopen persistence, the single-URL adapter, robots matching precedence, default-off browser behavior, injected rendering, browser failure/timeout/body-limit fallback, external cancellation, and browser redirect SSRF revalidation.

A supplemental local smoke test used the installed Chromium binary and a delayed JavaScript fixture; the renderer returned `renderer: "browser"` with the updated DOM text. A separate missing-binary run produced `crawl_browser_render_failed` and successfully fell back to static HTTP. No live external site was used.
