# Security provider prior-art and implementation note

## Scope

Implement the `security` provider from CISA KEV JSON and the NVD CVE API 2.0. The provider uses only Node standard library APIs and the frozen contracts in `src/types.ts`. No third-party runtime dependency is introduced.

Research performed on 2026-11-30 UTC. Live endpoints were inspected only for schema and behavior; automated tests use local mock servers.

## Prior-art gate

### 1. CISA Known Exploited Vulnerabilities catalog

- **URL:** https://www.cisa.gov/known-exploited-vulnerabilities-catalog
- **Data endpoint:** https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json
- **Schema endpoint:** https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities_schema.json
- **License:** CC0-1.0, verified at https://www.cisa.gov/sites/default/files/licenses/kev/license.txt
- **Maintenance evidence:** the live catalog reported `catalogVersion: 2026.11.30`, `dateReleased: 2026-11-30T19:44:39.2733Z`, and `count: 1810`; the catalog page stated that the JSON schema was updated 2026-09-02.
- **Exact endpoint/schema inspected:** top-level `title`, `catalogVersion`, `dateReleased`, `count`, `vulnerabilities`; vulnerability fields `cveID`, `vendorProject`, `product`, `vulnerabilityName`, `dateAdded`, `shortDescription`, `requiredAction`, `dueDate`, `knownRansomwareCampaignUse`, `forensicTriage`, `notes`, and `cwes`.
- **Decision:** **reimplement** a small TypeScript parser over the documented JSON schema. No CISA source code is copied.
- **Risks:** the feed is a single large JSON document; fields such as `forensicTriage` and `cwes` were added after older examples; dates are date-only; feed availability is outside the provider's control; third-party URLs in `notes` retain their own terms.

### 2. NVD CVE API 2.0

- **URL:** https://nvd.nist.gov/developers/vulnerabilities
- **Exact endpoint inspected:** https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=CVE-2024-3400
- **License:** **UNVER**. The official API documentation did not expose an SPDX identifier in the retrieved page. No NVD page text or source code is copied; the provider consumes the documented JSON response at runtime.
- **Maintenance evidence:** the live API returned `CVE-2024-3400` on 2026-11-30 UTC with `vulnStatus: Analyzed` and `lastModified: 2026-06-17T07:44:11.533`.
- **Exact response fields inspected:** `vulnerabilities[].cve.id`, `published`, `lastModified`, `vulnStatus`, `descriptions`, `metrics` (`cvssMetricV31` and `ssvcV203` in the sample), `references`, `weaknesses`, `cisaExploitAdd`, `cisaActionDue`, `cisaRequiredAction`, and `cisaVulnerabilityName`.
- **Decision:** **reimplement** response normalization with the standard library. No NVD source code is copied.
- **Risks:** public API rate limits; optional API key support is useful but not required; timestamps omit an explicit timezone; multiple CVSS versions and sources may disagree; references can be duplicated; vendor/product are not first-class CVE fields and may be absent.

### 3. vulsio/go-kev

- **URL:** https://github.com/vulsio/go-kev
- **License:** MIT, verified in `LICENSE` (copyright 2021 vulsio).
- **Maintenance evidence:** GitHub search API reported `pushed_at: 2026-07-20T15:40:19Z` and 26 stars when observed on 2026-11-30 UTC.
- **Exact source inspected:** `fetcher/kevuln/kevuln.go`, function `Fetch`, which fetches the CISA JSON feed and maps `catalog.Vulnerabilities` into `models.KEVuln`; `models/models.go`, type `KEVuln`; `commands/fetch-kevuln.go`, function `fetchKEVuln`.
- **Decision:** **reimplement**. The repository validates the field mapping and feed URL, but its Go/GORM/SQLite dependency graph is far too heavy for this provider. No source code is copied.
- **Risks:** the upstream parser substitutes a year-1000 date for malformed input, which would be misleading here; it hardcodes the feed URL; it has no parser-focused test for malformed records; maintenance is active but slower than the official feed.

## Implementation decisions

- Exact CVE queries call NVD and CISA KEV in parallel, then merge by CVE ID.
- Non-CVE queries search the CISA KEV catalog locally by CVE, vendor, product, title, description, notes, and CWE. Plain terms are ANDed; `vendor:`, `product:`, and `cve:` prefixes provide explicit field filters.
- Evidence IDs use `stableId('security', 'cve:<CVE-ID>')`, so KEV and NVD records for the same CVE converge.
- Severity preference is deterministic: CVSS v4.0, then v3.1, then v3.0, then v2; within a version, NVD primary metrics win, then other primary metrics, then any metric.
- Dates are normalized to ISO-8601 UTC. Date-only CISA values become midnight UTC.
- `knownExploited` is true when the CVE appears in KEV or NVD includes CISA KEV enrichment fields. A false value means “not marked in the sources consulted”, not proof that exploitation never occurred.
- HTTP requests honor the caller's `AbortSignal`, enforce an explicit timeout, and cap streamed response bytes before JSON parsing.
- Source failures are isolated: a working source can still produce evidence while the failed source contributes a diagnostic.

## Configuration

`createSecurityProvider(options)` accepts:

- `kevUrl` (default: official CISA JSON feed)
- `nvdUrl` (default: `https://services.nvd.nist.gov/rest/json/cves/2.0`)
- `timeoutMs` (default: 10,000)
- `maxResponseBytes` (default: 8 MiB)
- `nvdApiKey` (optional; also read from `NVD_API_KEY`)

The same fields may be supplied under `SearchContext.config.security` for per-request overrides. Tests point both URLs at a local mock server.

## Verification

Acceptance commands were run from the repository root on 2026-11-30 UTC:

```text
$ npm run build
> tsc -p tsconfig.json
exit 0

$ node --test tests/providers/security.test.mjs
tests 14
pass 14
fail 0
exit 0

$ npm run typecheck
> tsc -p tsconfig.json --noEmit
exit 0
```

The tests use only local mock HTTP servers. They cover KEV catalog filtering, exact CVE merging, severity/date/reference normalization, stable IDs, empty results, partial source failure, HTTP 429/503, timeout, caller abort, malformed JSON, malformed records, response-size limits, CVSS v2 fallback, and date filters.

Live verification was attempted with the built provider against the default CISA and NVD endpoints. The first attempt returned transient `network_error` diagnostics for both sources. A direct native fetch then returned HTTP 200 from CISA and an `ECONNRESET` from NVD. A second provider attempt succeeded:

```json
{
  "items": 1,
  "cveId": "CVE-2024-3400",
  "knownExploited": true,
  "severity": "critical",
  "sources": ["cisa-kev", "nvd"],
  "diagnostics": []
}
```
