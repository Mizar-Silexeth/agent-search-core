# npm provider prior-art and implementation note

## Scope

Implement npm package search against `https://registry.npmjs.org/-/v1/search` with Node standard library only. The search response already contains the normalized package fields needed by this project (`name`, `version`, `description`, `keywords`, `publisher`, `date`, links, and scores), so the provider does not perform an N+1 metadata fetch.

## Prior-art gate

Inspected on 2026-11-30 UTC. GitHub API metadata requests returned HTTP 403, so last-commit dates are marked `UNVER`; package versions below were read from the public npm registry on the same date.

| Candidate | URL | License | Maintenance evidence | Exact source file / function or endpoint | Decision | Risks |
|---|---|---|---|---|---|---|
| Official npm Registry API | https://github.com/npm/registry/blob/main/docs/REGISTRY-API.md#get-v1search | `UNVER` for the repository LICENSE; API use is governed by npm terms | Official `main` documentation retrieved 2026-11-30; last commit `UNVER` | `docs/REGISTRY-API.md`, `GET /-/v1/search`; query fields `text`, `size`, `from`, `quality`, `popularity`, `maintenance`; response `objects[].package`, `score`, `searchScore`, `total`, `time` | **reimplement** the small HTTP client with native `fetch` | Registry schema and ranking weights can change; rate limits and availability are external; no license is needed because no source is copied |
| npm CLI `libnpmsearch` | https://github.com/npm/cli/blob/latest/workspaces/libnpmsearch/lib/index.js | ISC, verified from `libnpmsearch@10.0.0` registry metadata | `libnpmsearch@10.0.0` and `npm@12.2.3` were latest on 2026-11-30; last commit `UNVER` | `workspaces/libnpmsearch/lib/index.js`, `searchStream()`; calls `npmFetch.json.stream('/-/v1/search', 'objects.*', ...)` and maps `package.date` to `Date` | **reimplement** the endpoint/query semantics; do not depend on or copy ISC code | ISC is not one of the dependency licenses allowed by this task; the upstream client brings caching, retry, proxy, and streaming dependencies that this provider does not need |
| `npm-registry-fetch` | https://github.com/npm/npm-registry-fetch/blob/main/lib/index.js | ISC, verified from `npm-registry-fetch@20.0.2` registry metadata and `LICENSE.md` | `npm-registry-fetch@20.0.2` was latest on 2026-11-30; last commit `UNVER` | `lib/index.js`, `regFetch()` / `fetchJSON()`; query serialization, `timeout`, `signal`, retry configuration, and JSON handling | **reimplement** only timeout, abort, query, and bounded JSON reading with native APIs | Native `fetch` does not reproduce npm CLI cache/retry/proxy behavior; redirects are rejected rather than followed to keep the request boundary explicit |

No code is copied from these candidates. No runtime dependency is added.

## Implementation decisions

- Use native `fetch`, `AbortController`, `ReadableStream` reading, and `TextDecoder`.
- Apply an explicit timeout, honor the caller's `AbortSignal`, and cap response bytes before JSON parsing.
- Return provider diagnostics for empty results, invalid items, upstream errors, aborts, timeouts, and malformed payloads.
- Build stable evidence IDs with `stableId('npm', 'package:<name>')`.
- Use the npm package page as the human-facing evidence URL and include the canonical registry metadata URL in `metadata.registryUrl`.
- Normalize publisher username, keywords, links, scores, and dates without inventing missing values.
- Support `since`, `until`, and `maxAgeDays` filters when a valid package date exists.

## Verification

Run from the repository root on 2026-11-30 UTC.

- `node --test tests/providers/npm.test.mjs` — exit 0; 14 tests, 14 pass, 0 fail. All HTTP traffic uses local `127.0.0.1` mock servers.
- npm-only strict TypeScript check — exit 0:

  ```bash
  ./node_modules/.bin/tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck src/providers/npm/index.ts src/providers/npm/client.ts src/providers/npm/normalize.ts
  ```

- Full `npm run build` — blocked twice by the same unrelated Arxiv error: `src/providers/arxiv/atom.ts: TS2349: This expression is not callable. Type 'String' has no call signatures.` The first report was line 322 and the second line 318 while that file was being edited. Per the task stop condition, no further full-build retry was made.
- Full `npm run typecheck` — attempted once; blocked by another provider at that time: `src/providers/docs/html.ts(137,18): TS2367: This comparison appears to be unintentional because the types 'string' and 'boolean' have no overlap.` It was not retried after the repeated Arxiv build failure.

Live registry search verification: `UNVER`. The test suite deliberately uses deterministic local fixtures and never calls the live npm API.
