# GitHub Pages landing page

Implemented for task-34. The landing page is a zero-dependency static site under `site/`, designed to be published as the GitHub Pages artifact for `Mizar-Silexeth/agent-search-core`.

## Scope

- `site/index.html` — semantic project homepage.
- `site/styles.css` — responsive editorial design, screenshot tabs, focus states, and reduced-motion support.
- `site/assets/demo-search.png` — copied from the existing Evidence Desk search screenshot.
- `site/assets/demo-answer.png` — copied from the existing Evidence Desk grounded-answer screenshot.
- `site/assets/favicon.svg` — local SVG evidence mark.
- `site/.nojekyll` — prevents Jekyll from reprocessing the static artifact.
- `docs/research/landing-page.md` — this report.

No existing CLI, runtime, demo server, package manifest, or shared documentation was modified.

## Design direction

The page reuses the Evidence Desk visual language: warm paper, dark ink, vermilion accents, serif display typography, monospace metadata, hard borders, offset shadows, and a subtle grid. The landing page translates the demo’s “evidence desk” metaphor into a project homepage rather than a generic SaaS layout.

The screenshot tabs use native radio inputs and CSS only. There is no client-side JavaScript, no framework, no external font, no tracker, and no CDN request.

## Information architecture

1. **Hero** — “Search that shows its work,” project positioning, GitHub/demo CTAs, and a real demo screenshot.
2. **Signal strip** — eight provider lines, 138 qrels, zero runtime dependencies, MIT license.
3. **Core capabilities** — evidence contract, providers, local retrieval, research loops, grounded answers, and agent interfaces.
4. **Demo** — accessible search/answer screenshot switcher with real Evidence Desk captures.
5. **Benchmark** — frozen dataset size, split, offline anchor results, citation precision, provider failures, and an explicit live-benchmark `UNVER` note.
6. **Install** — Node 24+ quick start and verification commands.
7. **MCP / DSH** — stdio MCP tools and the standalone DSH Host bundle adapter.
8. **Closing CTA and footer** — GitHub, demo, benchmark, and license links.

## Benchmark copy policy

The page only states facts backed by repository evidence:

- 138 frozen qrels and a 100/38 development/public-test split.
- Offline base and enhanced provider anchors both pass 8/8.
- Offline enhanced citation precision is 1.0 and provider failure count is 0 on the contract fixture.
- The full 138-case live benchmark has **not** been run; the page labels live quality `UNVER`.

This avoids turning fixture success into an unsupported live-quality claim.

## Asset provenance

Both PNG files are byte-for-byte copies of the existing repository screenshots:

- `docs/assets/demo-search.png` → `site/assets/demo-search.png`
- `docs/assets/demo-answer.png` → `site/assets/demo-answer.png`

No remote image, font, stylesheet, or script is referenced. All resource URLs in the HTML are relative so the page works at both a custom domain root and a project subpath.

## Accessibility

- Semantic `header`, `nav`, `main`, `section`, and `footer` landmarks.
- Skip-to-main link and visible focus outlines.
- Native radio group for screenshot selection, with checked state exposed to assistive technology.
- Descriptive image alt text and explicit width/height attributes to reduce layout shift.
- Heading hierarchy from one `h1` through section and card headings.
- Color is never the only claim-status signal; the benchmark note includes explicit text.
- Checked contrast ratios:
  - body text on paper: 14.38:1
  - muted text on paper: 4.93:1
  - primary button: 4.55:1
  - dark-section muted text: 9.47:1
  - `UNVER` badge: 5.64:1
- `prefers-reduced-motion` disables smooth scrolling and non-essential transforms/transitions.
- Responsive layouts collapse from three columns to two, then one.

## GitHub Pages publishing

Publish the **contents of `site/`** as the Pages artifact. The included `.nojekyll` file keeps the static assets untouched. Do not point Pages at the repository root, because the root contains source files rather than the landing artifact.

A GitHub Actions artifact job can upload `site/` directly, or the same contents can be copied to a `gh-pages` branch. No build step or package installation is required for the landing page itself.

## Verification

Verified at `2026-12-01T22:12:20Z` (UTC).

### Static checks

A Python standard-library `HTMLParser` check verified:

```text
PASS: 19 unique ids, 5 local assets, 3 accessible images, 18 headings
```

The same check asserted:

- no duplicate IDs;
- every internal anchor target exists;
- every local asset exists;
- no external `http(s)` script, stylesheet, or image resource;
- no inline style or inline script;
- every image has alt text and dimensions;
- required hero, capability, demo, benchmark, install, MCP, DSH, GitHub, and demo CTA copy is present;
- CSS has balanced braces, no `@import`, no remote `url(...)`, visible focus styles, and reduced-motion support.

### Local HTTP smoke

The static directory was served with Python’s standard-library HTTP server on loopback port `43221`:

```text
/ -> 200 text/html 14708 bytes
/styles.css -> 200 text/css 17627 bytes
/assets/favicon.svg -> 200 image/svg+xml 343 bytes
/assets/demo-search.png -> 200 image/png 176899 bytes
/assets/demo-answer.png -> 200 image/png 167159 bytes
title: True
sections: True
```

The smoke server was stopped after verification.

## Residual risks

- GitHub Pages deployment itself was not executed from this task; publishing the `site/` artifact remains an operator action.
- The screenshots are static captures of the local fixture demo, not live provider output.
- The page intentionally contains no analytics or remote fonts, so it cannot report visitor metrics by itself.
