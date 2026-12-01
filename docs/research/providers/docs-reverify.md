# Docs hidden-text remediation independent re-verification

- Verdict: **PASS**
- Verified at: `2026-12-01T00:57:52Z` (UTC).
- Reviewer role: docs provider owner/reviewer; reviewed the remediation already written by the prior agent and added one narrowly scoped follow-up fix inside the docs line.
- Scope: `src/providers/docs/**`, `tests/providers/docs.test.mjs`, and docs research reports only. No shared contract, other provider, package metadata, DSH profile, or service was changed.
- Live third-party documentation hosts: **UNVER**. Runtime tests used deterministic local `127.0.0.1` mock servers only.

## Finding

The original subtree-skip remediation is correct, but review found one remaining hidden-text leak: `isHidden()` accepted only quoted `aria-hidden` and `style` values. Valid unquoted HTML forms leaked into extracted content.

Reproduction against the emitted extractor:

```text
input: <section aria-hidden=true><p>UNQUOTED_ARIA_SECRET</p></section>
       <p style=display:none>UNQUOTED_STYLE_SECRET</p>
output before follow-up fix:
before UNQUOTED_ARIA_SECRET UNQUOTED_STYLE_SECRET after
```

The expanded regression fixture then reported **11 pass / 1 fail**, with both unquoted secret markers present in `item.content`.

## Source evidence

- `src/providers/docs/html.ts:79-90` parses attribute values in quoted double-quoted, single-quoted, or unquoted form, then applies the `hidden`, `aria-hidden`, `display:none`, and `visibility:hidden` checks to the parsed value.
- `src/providers/docs/html.ts:112-123` discards text inside a skipped subtree before title, heading, or normal visible-text handling.
- `src/providers/docs/html.ts:135-163` depth-tracks nested same-name elements, ignores HTML void elements when deciding whether to enter subtree-skip state, and sends hidden non-void elements into that state.
- `tests/providers/docs.test.mjs:106-145` exercises the public provider search path with quoted and unquoted hidden forms, nested hidden subtrees, a hidden inline heading span, hidden void elements, and visible content after each hidden region.

The follow-up fix is at the attribute-recognition root cause; it does not special-case the fixture strings.

## Fresh command evidence

Working directory: `/Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core`

```text
$ npm run build
> tsc -p tsconfig.json
exit 0

$ node --test tests/providers/docs.test.mjs
✔ docs provider filters a root sitemap by query and returns stable evidence
✔ docs provider optionally fetches and extracts readable text with verbatim citations
✔ docs provider excludes hidden element subtrees from extracted text
✔ docs provider follows sitemap indexes, decodes XML, canonicalizes URLs, and enforces scope
✔ docs provider returns an empty result with a useful diagnostic when nothing matches
✔ docs provider reports sitemap timeouts without hanging
✔ docs provider honors an external AbortSignal
✔ docs provider reports malformed sitemap XML as a format error
✔ docs provider caps response bodies before parsing
✔ docs provider isolates upstream HTTP errors
✔ docs provider blocks page redirects outside the configured root
✔ docs provider accepts per-search context configuration and keeps required fields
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

The previously reported site/knowledge full-tree blockers were not present in these final runs; both repository-wide commands exited 0.

## Residual limitations

- The extractor does not compute stylesheets, CSS classes, cascade order, or externally defined visibility. It filters HTML attributes and inline styles only.
- The parser is intentionally smaller than a browser DOM; highly malformed HTML remains approximate.
- Candidate matching occurs before optional page fetching, so body-only query matches are not discovered.

```json
{
  "verdict": "PASS",
  "defectFixed": true,
  "followupDefectFixed": true,
  "docsTests": {"exitCode": 0, "passed": 12, "failed": 0},
  "docsOnlyTypecheck": {"exitCode": 0},
  "build": {"exitCode": 0},
  "typecheck": {"exitCode": 0},
  "writeScope": "Docs source/test and docs research reports only; build regenerated dist/ as an explicit command side effect."
}
```
