# Site provider SSRF emergency fix

## Failure reproduced

- `npm run build` failed at `src/providers/site/index.ts:357` because the page-fetch call did not pass the newly required `allowInsecureLocalhost` option to `fetchText`.
- `node --test tests/providers/site.test.mjs` reported 8 failures. Local sitemap/page tests reached the new network policy without the explicit operator option, and the query-filter regression test still observed `query.filters.domains` being used as an allowlist source.

## Root causes

1. The sitemap fetch path passed `allowInsecureLocalhost`, but the page fetch path did not. This left local mock pages blocked even when the operator explicitly enabled localhost test mode.
2. The provider still fell back to `query.filters.domains` when no configured allowlist existed. That allowed a query to expand the network scope instead of only narrowing an operator-configured scope.
3. The SSRF policy already classified literal and resolved addresses and rechecked redirect targets, but the page path was not wired to the resolved policy option.

## Fix

- Passed `resolved.allowInsecureLocalhost` into the page `fetchText` call, matching the sitemap path.
- Removed the query-filter fallback. An allowlist must now come from configured domains, URL prefixes, or explicitly configured sitemap hosts. `query.filters.domains` and `excludeDomains` only narrow that configured scope.
- Kept manual redirect handling: every `Location` is resolved, checked against the page/sitemap allowlist, and passed through `assertUrlNetworkPolicy` before the next request.
- Added a regression proving `allowInsecureLocalhost: true` does not bypass private, link-local/metadata, or IPv6 unique-local blocks.

## Security semantics after fix

- Public HTTPS is the default network scope.
- Loopback HTTP(S) is blocked unless the factory option `allowInsecureLocalhost: true` is explicitly set. The option is intentionally read from factory defaults, not from per-query data or `SearchContext.config`.
- The localhost exception applies only when all resolved addresses are loopback. It does not allow RFC1918, CGNAT, link-local, metadata, multicast, reserved, or unknown addresses.
- Query filters cannot create an allowlist. With no configured scope, the provider returns `site_allowlist_required` and performs no fetch.
- Redirect targets are revalidated hop by hop against both allowlist scope and network policy.

## Residual risk

DNS is resolved for policy validation and then resolved again by `fetch`; this does not eliminate DNS rebinding for an operator-trusted hostname. Pinning the validated address in the HTTP dispatcher would require a larger transport change and is not part of this emergency fix.
