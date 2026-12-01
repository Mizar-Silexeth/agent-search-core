# Cross-line license and dependency provenance review

Audit timestamp: 2026-12-01T00:31:25Z  
Scope: all eight provider lines under `agent-search-core` (`github`, `npm`, `arxiv`, `docs`, `security`, `news`, `site`, `knowledge`).  
Mode: read-only source/provenance audit. No provider code, tests, build output, configuration, or dependency manifests were modified. This report is the only authored file.

## Executive conclusion

**Status: PASS with provenance caveats.**

- The project is MIT-licensed.
- There are **no production npm dependencies**. `npm ls --omit=dev --depth=0` reports an empty tree, and `npm pkg get dependencies optionalDependencies peerDependencies bundledDependencies` returns `{}`.
- The only installed third-party packages are development dependencies: `@types/node` (MIT), `typescript` (Apache-2.0), and transitive `undici-types` (MIT).
- All eight providers import only project-local modules, Node built-ins, or platform Web APIs. No provider imports another provider.
- No AGPL/GPL/custom-licensed third-party code was detected in `src/` or generated `dist/`.
- No Exa or Tavily runtime dependency was detected.
- No SearXNG core dependency was detected.
- No copied-code, copyright, SPDX, or upstream-source markers were found in provider source. The research notes consistently record reimplementation or design-only adaptation rather than code copying.
- Runtime network dependencies are limited to the official GitHub, npm, arXiv, CISA, and NVD services, plus operator-configured documentation sites, RSS/Atom feeds, and allowlisted sites. The knowledge provider is local-only.

The caveats are service/data terms rather than code licenses: the arXiv API/site license, NVD data/API license, and npm registry repository license are recorded as `UNVER` in the research notes. No upstream code or page text is copied, but deployment remains subject to those services' terms and availability.

## Dependency baseline

| Layer | Evidence | License/provenance | Result |
|---|---|---|---|
| Project | [LICENSE](<项目源码/agent-search-core/LICENSE#L1-L21>), [package.json](<项目源码/agent-search-core/package.json#L1-L23>) | MIT; copyright 2026 Mizar Silexeth | Pass |
| Production npm dependencies | [package.json](<项目源码/agent-search-core/package.json#L19-L22>), [package-lock.json](<项目源码/agent-search-core/package-lock.json#L6-L50>) | None declared; `npm ls --omit=dev --depth=0` empty | Pass |
| `@types/node` 24.13.3 | [lockfile](<项目源码/agent-search-core/package-lock.json#L19-L28>), [package metadata](<项目源码/agent-search-core/node_modules/@types/node/package.json#L1-L7>), [license](<项目源码/agent-search-core/node_modules/@types/node/LICENSE#L1-L21>) | MIT; development only | Pass |
| `typescript` 5.9.3 | [lockfile](<项目源码/agent-search-core/package-lock.json#L29-L42>), [package metadata](<项目源码/agent-search-core/node_modules/typescript/package.json#L1-L7>), [license](<项目源码/agent-search-core/node_modules/typescript/LICENSE.txt#L1-L7>) | Apache-2.0; development only | Pass |
| `undici-types` 7.18.2 | [lockfile](<项目源码/agent-search-core/package-lock.json#L43-L49>), [package metadata](<项目源码/agent-search-core/node_modules/undici-types/package.json#L1-L14>), [license](<项目源码/agent-search-core/node_modules/undici-types/LICENSE#L1-L21>) | MIT; transitive development dependency of `@types/node` | Pass |
| Node platform APIs | [architecture contract](<项目源码/agent-search-core/docs/01-架构与契约.md#L35-L44>) | Node.js is MIT; built-in `fetch` is backed by Undici (MIT); built-in `node:sqlite` exposes SQLite (public domain) | Pass; platform provenance, not npm runtime dependencies |

The frozen contract explicitly limits dependencies to MIT/Apache-2.0/BSD and requires third-party dependencies to be documented in provider research notes ([architecture contract](<项目源码/agent-search-core/docs/01-架构与契约.md#L35-L44>)). The project decisions separately reject copying SearXNG/Mwmbl/Stract AGPL code and reject Exa/Tavily as runtime dependencies ([DECISIONS](<项目源码/agent-search-core/docs/state/DECISIONS.md#L3-L22>)).

## Per-provider findings

| Provider | Imports | Runtime network dependency | License/provenance review | Flags |
|---|---|---|---|---|
| `github` | Only `../../util.js` and `../../types.js` ([source](<项目源码/agent-search-core/src/providers/github/index.ts#L1-L10>)) | Default `https://api.github.com`; configurable `baseUrl`/`endpoint` ([source](<项目源码/agent-search-core/src/providers/github/index.ts#L15-L31>)) | Research note records GitHub MCP server MIT, go-github BSD-3-Clause, and Octokit MIT as inspected prior art, with no code copied and no dependency added ([research](<项目源码/agent-search-core/docs/research/providers/github.md#L11-L22>)) | None |
| `npm` | Only local contract, client, normalizer, and util modules ([source](<项目源码/agent-search-core/src/providers/npm/index.ts#L1-L11>)) | Default `https://registry.npmjs.org/-/v1/search`; configurable `endpoint`; native `fetch` ([source](<项目源码/agent-search-core/src/providers/npm/index.ts#L15-L23>), [client](<项目源码/agent-search-core/src/providers/npm/client.ts#L29-L38>)) | `libnpmsearch` and `npm-registry-fetch` are ISC prior art, but the note explicitly rejects copying or depending on them; no runtime dependency ([research](<项目源码/agent-search-core/docs/research/providers/npm.md#L11-L17>)) | None; ISC prior art is documented but absent from the dependency graph |
| `arxiv` | Only local util/types/parser modules ([source](<项目源码/agent-search-core/src/providers/arxiv/index.ts#L1-L12>)) | Default `https://export.arxiv.org/api/query`; configurable `endpoint`; native `fetch` ([source](<项目源码/agent-search-core/src/providers/arxiv/index.ts#L14-L33>), [fetch site](<项目源码/agent-search-core/src/providers/arxiv/index.ts#L126>)) | `arxiv.py` MIT and feedparser BSD-2-Clause were design references only; `sax-js` BlueOak-1.0.0 was explicitly rejected; no code copied ([research](<项目源码/agent-search-core/docs/research/providers/arxiv.md#L19-L56>)) | No code-license flag; arXiv API/site license remains `UNVER` |
| `docs` | Only local contract/util/HTML/HTTP/sitemap/options modules ([source](<项目源码/agent-search-core/src/providers/docs/index.ts#L1-L14>)) | Operator-configured roots, sitemap URLs, and pages fetched with native `fetch`; no fixed hosted search service ([HTTP source](<项目源码/agent-search-core/src/providers/docs/http.ts#L29-L43>)) | Sitemap protocol semantics, Mozilla Readability Apache-2.0, fast-xml-parser MIT, and Docusaurus MIT were reimplemented or adapted semantically; no code copied ([research](<项目源码/agent-search-core/docs/research/providers/docs.md#L7-L55>)) | None |
| `security` | Only local contract/util/HTTP/parser/type modules ([source](<项目源码/agent-search-core/src/providers/security/index.ts#L1-L27>)) | Default CISA KEV JSON and NVD CVE API 2.0; both configurable; native `fetch` ([source](<项目源码/agent-search-core/src/providers/security/index.ts#L31-L38>), [HTTP source](<项目源码/agent-search-core/src/providers/security/http.ts#L35-L68>)) | CISA KEV is CC0-1.0; NVD license is `UNVER`; vulsio/go-kev MIT was reimplemented without copying ([research](<项目源码/agent-search-core/docs/research/providers/security.md#L11-L39>)) | No code-license flag; NVD data/API license remains `UNVER` |
| `news` | Only local contract/util/feed modules ([source](<项目源码/agent-search-core/src/providers/news/index.ts#L1-L10>)) | Operator-configured RSS/Atom feed URLs fetched with native `fetch`; no fixed hosted search API ([fetch site](<项目源码/agent-search-core/src/providers/news/index.ts#L227>)) | fast-xml-parser, rss-parser, and node-feedparser are MIT prior art; all were reimplemented with no copied code and no runtime dependency ([research](<项目源码/agent-search-core/docs/research/providers/news.md#L7-L47>)) | None |
| `site` | Only local contract/util/allowlist/HTML/HTTP/options/sitemap modules ([source](<项目源码/agent-search-core/src/providers/site/index.ts#L1-L25>)) | Operator-configured allowlisted domains/URL prefixes, sitemaps, `robots.txt`, and pages fetched with native `fetch`; no fixed hosted search service ([HTTP source](<项目源码/agent-search-core/src/providers/site/http.ts#L61-L86>)) | Mozilla Readability Apache-2.0, sitemap.js MIT, htmlparser2 MIT, and Undici MIT were reimplemented or adapted behaviorally; no code copied ([research](<项目源码/agent-search-core/docs/research/providers/site.md#L7-L70>)) | None |
| `knowledge` | Node built-ins plus local modules only; dynamic import is `node:sqlite` ([source](<项目源码/agent-search-core/src/providers/knowledge/index.ts#L1-L23>), [engine](<项目源码/agent-search-core/src/providers/knowledge/engines.ts#L34-L45>)) | None. Local filesystem scanning and in-memory indexing only. | Node.js MIT and SQLite public domain through `node:sqlite`; MiniSearch MIT was reimplemented; no third-party package or copied source ([research](<项目源码/agent-search-core/docs/research/providers/knowledge.md#L7-L45>)) | None |

## Forbidden-dependency checks

### AGPL/GPL/custom-licensed code

**Not detected.**

- The prior-art gate allows only MIT/Apache-2.0/BSD code and restricts AGPL/GPL/custom licenses to read-only design or separate processes ([prior-art gate](<项目源码/agent-search-core/docs/research/prior-art.md#L3-L20>)).
- SearXNG, Mwmbl, and Stract are documented as AGPL-3.0 prior art and are explicitly excluded from the core ([prior-art table](<项目源码/agent-search-core/docs/research/prior-art.md#L9-L20>), [DECISIONS](<项目源码/agent-search-core/docs/state/DECISIONS.md#L3-L17>)).
- Static scans of `src/` and `dist/` found no AGPL/GPL/custom-license notices, SPDX tags, copied-code comments, or upstream source attribution markers in provider code.
- The BlueOak-licensed `sax-js` candidate was rejected rather than imported or copied ([arXiv research](<项目源码/agent-search-core/docs/research/providers/arxiv.md#L40-L47>)).

### Exa/Tavily runtime dependency

**Not detected.**

- No `exa`, `tavily`, `api.exa.ai`, or `api.tavily.com` reference exists in `src/` or `dist/`.
- Exa MCP and Tavily MCP are documented as MIT clients used only as quality references, not runtime dependencies ([state research](<项目源码/agent-search-core/docs/state/RESEARCH.md#L5-L12>), [DECISIONS](<项目源码/agent-search-core/docs/state/DECISIONS.md#L19-L22>)).

### SearXNG core dependency

**Not detected.**

- No SearXNG import, endpoint, process spawn, package dependency, or core adapter exists in `src/` or `dist/`.
- The architecture permits only a future optional adapter and forbids SearXNG from becoming the sole backend ([architecture](<项目源码/agent-search-core/docs/01-架构与契约.md#L3-L10>), [DECISIONS](<项目源码/agent-search-core/docs/state/DECISIONS.md#L14-L17>)).

## Runtime network inventory

| Provider | Default remote services | Configurability | Notes |
|---|---|---|---|
| `github` | `api.github.com` | Base URL/endpoint override | Token optional; code search skipped without token |
| `npm` | `registry.npmjs.org` | Endpoint override | Redirects rejected by the client |
| `arxiv` | `export.arxiv.org` | Endpoint override | Serialized 3-second request interval |
| `docs` | None fixed | Roots, sitemap URLs, page URLs | Fetches only configured/discovered HTTP(S) resources with scope checks |
| `security` | `www.cisa.gov`, `services.nvd.nist.gov` | KEV/NVD URL overrides | Exact CVE queries may contact both sources |
| `news` | None fixed | Feed URL list | Fetches configured RSS/Atom feeds |
| `site` | None fixed | Allowlisted domains/URLs, sitemaps, robots discovery | Re-checks allowlist on redirects |
| `knowledge` | None | Local roots only | No network APIs or hosted index |

Configurable endpoints mean an operator could point a provider at a different HTTP service. That is deployment configuration, not a built-in Exa/Tavily or SearXNG dependency.

## Residual provenance caveats

1. **Service/data terms are not code licenses.** arXiv API/site terms, NVD data/API terms, and npm registry repository licensing are recorded as `UNVER`. The providers consume structured responses at runtime and do not copy upstream source or page text, but production use should separately confirm those terms.
2. **Platform components are external to the npm lockfile.** Native `fetch` relies on Node's Undici implementation (MIT), and `node:sqlite` relies on the runtime's SQLite build (public domain). These are runtime-platform provenance dependencies, not package dependencies.
3. **Generated output was included in the scan.** `dist/src/providers/**` mirrors the current source and contains the same local imports and official endpoints; the duplicate `dist/providers/github/index.js` artifact is also clean. No generated artifact introduces a forbidden service or license marker.

## Verification commands and observations

```text
$ npm ls --omit=dev --depth=0
agent-search-core@0.0.1
`-- (empty)

$ npm pkg get dependencies optionalDependencies peerDependencies bundledDependencies
{}
```

An in-memory TypeScript emit using the project's `tsconfig.json` was compared against every generated JavaScript artifact under `dist/src/`: **34 compared, 0 mismatches**. The duplicate `dist/providers/github/index.js` was byte-identical to `dist/src/providers/github/index.js`.

Static checks covered:

- all `import`, `require`, and dynamic `import` statements in `src/`;
- all `fetch` call sites and literal HTTP(S) endpoints in `src/` and `dist/`;
- forbidden terms `exa`, `tavily`, `searxng`, `api.exa.ai`, and `api.tavily.com`;
- license/copied-code markers including `copyright`, `license`, `SPDX`, `copied`, `adapted`, `derived from`, `fork`, and `based on`;
- all eight provider research notes plus the cross-line prior-art and decision records.

## Final disposition

No license or dependency blocker was found in the eight provider lines. The implementation matches the project's stated MIT/Apache-2.0/BSD-only, zero-runtime-dependency, non-Exa/Tavily, non-SearXNG-core design. Keep the three `UNVER` service/data-term items visible before external redistribution or production deployment.
