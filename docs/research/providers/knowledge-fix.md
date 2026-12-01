# Knowledge provider emergency fix

## Scope

Correct the two remaining knowledge-line acceptance failures without changing shared contracts or other providers. Production source already contained the required root-precedence and path-redaction behavior; this pass corrected the failing test assumptions and re-verified the implementation.

## Root cause findings

### 1. Factory-root precedence test used the wrong token semantics

`resolveSettings()` selects roots with `options.roots ?? config.roots`, so factory roots are authoritative whenever supplied. A manual probe confirmed:

- query `factory` returned `factory.md` from the factory root;
- query `request` returned no items even though `context.config.roots` pointed at the request root.

The failing test queried `canarytoken`, which is only an infix of `factorycanarytoken` and `requestcanarytoken`. The provider intentionally implements prefix AND matching, not arbitrary substring matching. The test now queries the exact `factorycanarytoken` token and adds a negative `requestcanarytoken` assertion, directly proving that request config cannot override factory roots.

### 2. macOS canonical path assertion omitted `/private`

The default-redaction assertions passed: no `url`, `filePath`, `rootPath`, absolute locator, or `file://` URL is exposed unless `includeAbsolutePaths: true`.

The remaining failure was in the explicit-exposure assertion. On macOS, `/var/...` resolves to `/private/var/...`; the provider deliberately uses canonical real paths for containment and explicit exposure. The test now computes `realpath(root)` and `realpath(filePath)` before comparing exposed metadata and URLs.

### 3. `scan.ts` compile concern

The reported `scan.ts` compile error was not reproducible. Isolated strict typecheck and the full project build both exit 0.

## Security behavior retained

- Factory `roots` take precedence over `context.config.roots`; config roots remain a fallback only when factory roots are omitted.
- Canonical real roots are used for traversal and containment checks, including `/private/var` resolution on macOS.
- Symbolic links are skipped and file opens use `O_NOFOLLOW` where available.
- Default evidence uses root-relative locators and omits absolute path metadata and `file://` URLs.
- Absolute paths appear only when the factory explicitly sets `includeAbsolutePaths: true`.

## Files changed in this pass

- `tests/providers/knowledge.test.mjs`
- `docs/research/providers/knowledge-fix.md`
- `docs/research/providers/knowledge-reverify.md`
