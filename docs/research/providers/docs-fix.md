# Docs provider hidden-text remediation

## Defect

Hidden page content could leak into extracted documentation text. The extractor recognized `hidden`, `aria-hidden="true"`, inline `display:none`, and inline `visibility:hidden`, but it skipped only the opening tag. Child text was still appended to the visible content.

## Root cause

In `src/providers/docs/html.ts`, the `isHidden(raw)` branch used `continue` without entering the existing subtree-skip state. As a result, text and nested elements inside a hidden element were processed as visible content.

## Change

- Hidden elements now enter the same depth-tracked subtree-skip state used for scripts, styles, and other excluded elements.
- Text inside a skipped subtree is discarded before title/heading handling, so a hidden inline element inside a heading cannot leak through the heading-specific text path.
- Nested elements with the same tag name are counted so the skip ends at the matching outer closing tag.
- HTML void elements are tracked explicitly. A hidden void element such as `<input hidden>` is ignored without causing all following visible content to be skipped.
- Reviewer follow-up: `attributeValue()` now parses quoted and unquoted attribute values, so valid HTML such as `aria-hidden=true` and `style=display:none` is filtered just like its quoted form.
- No shared contracts, sitemap parsing, scope handling, or other providers were changed.

## Regression fixture

Added `docs provider excludes hidden element subtrees from extracted text` to `tests/providers/docs.test.mjs`. Its inline HTML fixture covers:

- boolean `hidden` with nested content and a nested same-name element;
- a hidden inline span inside a heading;
- quoted `aria-hidden="true"` and unquoted `aria-hidden=true`;
- quoted inline `style="display: none"` and unquoted `style=display:none`;
- inline `visibility:hidden`;
- visible text before and after the hidden regions;
- a hidden void element followed by visible text.

Red-green evidence:

- Before the source fix, `npm run build` passed and the docs line test reported 11 pass / 1 fail. The failing assertion showed the hidden secret markers in `item.content`, confirming leakage on the old behavior.
- Expanding the fixture with a hidden span inside a heading exposed a second text path that bypassed the normal visible-text guard. The final fix gates that path as well.
- After the final source fix, the docs line test reported 12 pass / 0 fail.
- Reviewer follow-up reproduced a remaining leak for unquoted `aria-hidden=true` and `style=display:none`: the expanded regression fixture reported 11 pass / 1 fail, and the extracted text contained `UNQUOTED_ARIA_HIDDEN_SECRET` and `UNQUOTED_DISPLAY_NONE_SECRET`. Parsing attribute values instead of matching quoted strings fixed the root cause; the same fixture then passed.

## Verification

Working directory: `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core`

Final reviewer run: `2026-12-01T00:57:52Z` (UTC).

```text
$ npm run build
> tsc -p tsconfig.json
exit 0

$ node --test tests/providers/docs.test.mjs
ℹ tests 12
ℹ suites 0
ℹ pass 12
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
exit 0

$ npm run typecheck
> tsc -p tsconfig.json --noEmit
exit 0

$ ./node_modules/.bin/tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck src/providers/docs/index.ts src/providers/docs/options.ts src/providers/docs/http.ts src/providers/docs/sitemap.ts src/providers/docs/html.ts
exit 0
```

The existing sitemap-index, XML, canonicalization, scope-filtering, timeout, abort, malformed-XML, response-limit, HTTP-error, redirect, stable-ID, and per-search configuration tests remained passing.

## Residual risks

- The extractor remains a deliberately small standard-library parser. It recognizes hidden state from attributes and inline styles; it does not compute a full CSS cascade or stylesheet-derived visibility.
- Highly malformed HTML can still produce approximate extraction because the parser is not a full DOM implementation.
