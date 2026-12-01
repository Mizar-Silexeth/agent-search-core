# Site provider SSRF reverification

## Verdict

PASS. The full tree builds, the site suite passes, and the SSRF regressions are covered without live external requests.

## Command evidence

```text
npm run build
exit 0
> agent-search-core@0.0.1 build
> tsc -p tsconfig.json
```

```text
node --test tests/providers/site.test.mjs
exit 0
18 tests, 18 pass, 0 fail, 0 cancelled, 0 skipped
duration_ms 270.633583
```

```text
npm run typecheck
exit 0
> agent-search-core@0.0.1 typecheck
> tsc -p tsconfig.json --noEmit
```

## Reverified behaviors

- `allowInsecureLocalhost: true` is passed to both sitemap and page fetches, restoring local mock sitemap/robots/redirect tests.
- The same option is not read from query data or `SearchContext.config`; only the factory/operator default can enable loopback test mode.
- With no configured domains, URL prefixes, or sitemap hosts, `query.filters.domains` cannot create an allowlist. The provider returns `site_allowlist_required` and performs zero fetches.
- Private, CGNAT, link-local/metadata, multicast, reserved, loopback, IPv6 unique-local, and IPv4-mapped loopback literals are blocked before `fetch` by default.
- `allowInsecureLocalhost: true` allows loopback only; regression coverage confirms it does not allow `10.0.0.1`, `169.254.169.254`, or `fd00::1`.
- A redirect from an allowed public origin to `127.0.0.1` is rejected before the redirected request, even when `127.0.0.1` is present in the configured domain list.
- Original sitemap index, CDATA/namespace, robots.txt discovery, in-scope redirect, blocked redirect, timeout, abort, malformed XML, response-size, HTTP-error, and stable-evidence tests all pass.

## Residual risk

DNS rebinding remains theoretically possible because policy validation and `fetch` perform separate DNS resolutions. The allowlist and pre-fetch address classification block direct private/loopback access and redirect-based SSRF, but do not pin a validated DNS answer into the connection.
