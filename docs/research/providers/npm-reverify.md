# npm reverification

Reverified on 2026-12-01 UTC after the publisher/author fix.

## npm tests

Command:

```bash
node --test tests/providers/npm.test.mjs
```

Result: exit 0.

```text
tests 15
pass 15
fail 0
cancelled 0
skipped 0
duration_ms 224.752208
```

The suite uses only local `127.0.0.1` mock servers. It covers the fixture anchor, publisher/author separation, empty results, timeout, caller abort, upstream HTTP errors, invalid JSON, malformed schema, malformed items, response-size limits, date filtering, empty queries, limit clamping, and unavailable README content.

## Isolated TypeScript check

Command:

```bash
./node_modules/.bin/tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck src/providers/npm/index.ts src/providers/npm/client.ts src/providers/npm/normalize.ts
```

Result: exit 0 with no diagnostics.

## Compiled artifact check

The tests import `dist/src/providers/npm/index.js`. The compiled `dist/src/providers/npm/normalize.js` was inspected and contains the new `normalizeAuthor()` path and the `author === undefined` guard, so the regression test exercised the compiled fix rather than stale output.

## Full-tree acceptance status

Full-tree `npm run build`, `node --test tests/providers/npm.test.mjs`, and `npm run typecheck` were not rerun in this pass. The lead reported that the full tree is currently blocked by the site and knowledge provider lines. Full-tree status is therefore `UNVER` for this pass, not PASS.

When those lines stabilize, rerun:

```bash
npm run build
node --test tests/providers/npm.test.mjs
npm run typecheck
```

Live npm registry verification remains `UNVER`; acceptance tests intentionally do not call live external APIs.
