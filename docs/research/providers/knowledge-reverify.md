# Knowledge provider re-verification

Date: 2026-11-30 (UTC)

## Commands and results

Run from the `agent-search-core` repository root:

```bash
npm run build
npm run typecheck
node --test tests/providers/knowledge.test.mjs
```

Results:

- `npm run build` — exit 0.
- `npm run typecheck` — exit 0.
- `node --test tests/providers/knowledge.test.mjs` — exit 0; `tests 16`, `pass 16`, `fail 0`, `cancelled 0`, `skipped 0`.

## Additional isolated check

```bash
./node_modules/.bin/tsc --noEmit \
  --target ES2023 --module NodeNext --moduleResolution NodeNext \
  --lib ES2023,DOM --strict --noUncheckedIndexedAccess \
  --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck \
  src/providers/knowledge/*.ts
```

Result: exit 0 with no diagnostics. This directly covers `scan.ts` and every other knowledge provider source file.

## Targeted evidence

- Factory roots remain authoritative when `context.config.roots` supplies a different directory.
- Request-only content is not returned when factory roots are configured.
- Default results contain no absolute path metadata, absolute locator, or `file://` URL.
- Explicit `includeAbsolutePaths: true` exposes canonical real paths; macOS `/var` is correctly asserted as `/private/var`.
- All prior anchor, fallback, citation, symlink, abort, chunking, CJK, diacritic, and bounded-scan tests remain green.
