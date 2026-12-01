# arXiv strict-date fix re-verification

Verified: 2026-12-01T00:56:15Z  
Runtime: Node v24.20.0, npm 11.19.0, Darwin 27.2.0 arm64  
Verdict: **PASS**

## Scope

Re-reviewed the strict date remediation in:

- `src/providers/arxiv/atom.ts`
- `tests/providers/arxiv.test.mjs`
- `docs/research/providers/arxiv-fix.md`

No shared contract, other provider, package manifest, or lockfile was modified.

## Findings

1. **Root cause confirmed.** The previous `Date.parse()` path accepted partial values such as `2021-01-01` and rolled impossible dates such as `2021-02-30` forward. That could change or invent evidence dates.
2. **Syntax is now strict.** `normalizeDate()` requires a complete RFC3339 date-time with seconds and either `Z`/`z` or a numeric `±HH:MM` offset. Date-only, timezone-less, space-separated, and malformed values are omitted.
3. **Calendar and clock fields are validated.** Month/day validity includes leap years; hour, minute, second, and offset ranges are checked before normalization.
4. **Valid values normalize deterministically.** Tests confirm leap day, fractional seconds, lowercase `t`, positive offsets, and year-boundary offset conversion.
5. **Invalid values are not fabricated.** Impossible and partial dates remain absent from `ArxivEntry`; no fallback date is synthesized.
6. **Conservative limitations are explicit.** RFC3339 leap seconds (`:60`) are omitted because ECMAScript `Date` cannot represent them without changing the instant. Fractional seconds beyond milliseconds are truncated to ECMAScript precision.

## Regression coverage reviewed

The suite now includes three date-focused tests:

- impossible calendar dates are omitted;
- partial/non-RFC3339 forms are omitted;
- valid RFC3339 values and offsets normalize correctly.

These are parser-level deterministic fixtures and do not contact the live API.

## Command evidence

Commands run from the repository root.

### Full build

```bash
npm run build
```

Exit 0. The full tree was stable at re-verification time; the previously reported site/knowledge build blockage was no longer present.

### Arxiv provider tests

```bash
node --test tests/providers/arxiv.test.mjs
```

Exit 0: **14 tests passed, 0 failed**. The run included the anchor `2107.07567`, empty feed, abort/timeout/HTTP error isolation, malformed XML, response cap, Atom boundaries, all three strict-date tests, DTD rejection, request spacing, and queued cancellation.

### Isolated Arxiv typecheck

```bash
./node_modules/.bin/tsc --noEmit \
  --target ES2023 \
  --module NodeNext \
  --moduleResolution NodeNext \
  --lib ES2023,DOM \
  --strict \
  --noUncheckedIndexedAccess \
  --exactOptionalPropertyTypes \
  --esModuleInterop \
  --skipLibCheck \
  --forceConsistentCasingInFileNames \
  src/providers/arxiv/index.ts
```

Exit 0.

### Full workspace typecheck

```bash
npm run typecheck
```

Exit 0.

## Live API status

No live request was needed for this date-only re-verification. Automated evidence is entirely local; live availability remains an operational concern rather than a date-parser correctness gate.

## Final assessment

The strict-date remediation addresses F1 from `arxiv-verify.md`, has direct regression coverage, and passes both isolated and full-workspace verification. Verdict: **PASS**.
