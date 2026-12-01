# arXiv date validation remediation

Date: 2026-12-01 UTC

## Defect and root cause

`normalizeDate()` in `src/providers/arxiv/atom.ts` delegated directly to `Date.parse()`. That API accepts some non-RFC3339 partial values and normalizes impossible calendar dates instead of rejecting them:

```text
2021-02-30T00:00:00Z -> 2021-03-02T00:00:00.000Z
2021-01-01              -> 2021-01-01T00:00:00.000Z
```

The first value changes the upstream date; the second invents a midnight time that the Atom source did not provide. Both can pollute the evidence chain.

## Fix

- Replaced `Date.parse()` with explicit RFC3339 date-time syntax validation in the arXiv parser.
- Validate month/day against the Gregorian calendar, including leap years.
- Validate hour/minute/second and numeric timezone-offset ranges.
- Require a complete date-time with `T`/`t` and either `Z`/`z` or a numeric `±HH:MM` offset. Date-only, timezone-less, space-separated, and other partial formats are omitted.
- Normalize valid offsets to UTC ISO form with millisecond precision. Fractional seconds beyond milliseconds are truncated, matching ECMAScript `Date` precision.
- Keep invalid dates omitted from `ArxivEntry`; no shared contract or other provider was changed.

RFC3339 leap-second values (`:60`) are conservatively omitted because ECMAScript `Date` cannot represent them without converting them into a different instant.

## Regression coverage

Added tests in `tests/providers/arxiv.test.mjs` for:

- Impossible dates: `2021-02-30T00:00:00Z` and `2021-02-29T00:00:00Z` are omitted.
- Partial/non-RFC3339 dates: `2021-01-01`, `2021-02-30`, timezone-less date-times, space separators, `24:00:00`, and `+24:00` offsets are omitted.
- Valid RFC3339 values: leap day, fractional seconds, positive offsets, lowercase `t`, and offset normalization across a year boundary.

### Red/green evidence

Before the source fix, the two regression tests failed on the existing implementation:

```text
✖ Atom date parsing omits impossible calendar dates
  actual:   2021-03-02T00:00:00.000Z
  expected: undefined

✖ Atom date parsing requires complete RFC3339 date-times
  actual:   2021-01-01T00:00:00.000Z
  expected: undefined
```

After the fix, the full arXiv line suite passed: 14 tests, 14 passed, 0 failed.

## Verification

Commands run from the repository root:

```bash
npm run build
node --test tests/providers/arxiv.test.mjs
npm run typecheck
```

Final results:

- `npm run build` — exit 0.
- `node --test tests/providers/arxiv.test.mjs` — exit 0; 14/14 passed.
- `npm run typecheck` — exit 0.

An earlier build attempt hit an unrelated concurrent npm-provider error (`normalizeAuthor` missing in `src/providers/npm/normalize.ts`). It was not reproduced on the next build and was not modified by this task.

### Independent re-verification

On 2026-12-01T00:56:15Z, the reviewer reran the full build, the 14-test Arxiv suite, an isolated Arxiv typecheck, and the full workspace typecheck. All exited 0. The full tree was stable at that time; the earlier site/knowledge blockage was no longer present. Detailed evidence is recorded in `arxiv-reverify.md`.

## Scope

Modified only:

- `src/providers/arxiv/atom.ts`
- `tests/providers/arxiv.test.mjs`
- `docs/research/providers/arxiv-fix.md`
- `docs/research/providers/arxiv-reverify.md`

The requested build regenerated `dist/` output.
